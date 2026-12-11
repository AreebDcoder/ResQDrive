# main.py
# ════════════════════════════════════════════════════════════════════════════════
# ResQDrive Module 6.14 — Damage Assessment Microservice (YOLO / PyTorch Mode)
# ════════════════════════════════════════════════════════════════════════════════
#
# ARCHITECTURE SUMMARY:
# 1. Car-Verification Gate (MobileNetV2 ImageNet):
#    Verifies if the photo contains a car or car part before damage evaluation.
#
# 2. YOLO Object Detection Model (trained.pt):
#    Detects damage classes with bounding box localization:
#    ["dent", "scratch", "crack", "glass shatter", "lamp broken", "tire flat"].
#
# 3. Car Parts Segmentation Model (parts_segmentation.pt):
#    Performs instance segmentation on 15 distinct car parts (bumper, hood, door, etc.).
# ════════════════════════════════════════════════════════════════════════════════

import os
import io
import time
import numpy as np
from PIL import Image
from fastapi import FastAPI, File, UploadFile, HTTPException

try:
    import tensorflow as tf
    from tensorflow.keras.applications.mobilenet_v2 import MobileNetV2, preprocess_input, decode_predictions
    HAS_TENSORFLOW = True
except ImportError:
    HAS_TENSORFLOW = False
try:
    import tensorflow.lite as tflite
except ImportError:
    tflite = None

# Ultralytics YOLO import
try:
    from ultralytics import YOLO
    HAS_ULTRALYTICS = True
except ImportError:
    HAS_ULTRALYTICS = False

from ml_inference import ml_router, load_models

app = FastAPI(title="ResQDrive Damage Assessment Microservice")
app.include_router(ml_router)

@app.on_event("startup")
def startup_event():
    load_models()

CLASSES = ["crack", "dent", "glass_shatter", "lamp_broken", "scratch", "tire_flat"]

NORMALIZE_DAMAGE_TYPE = {
    "shattered_glass": "glass_shatter",
    "glass_shatter": "glass_shatter",
    "broken_lamp": "lamp_broken",
    "lamp_broken": "lamp_broken",
    "flat_tire": "tire_flat",
    "tire_flat": "tire_flat",
    "dent": "dent",
    "scratch": "scratch",
    "crack": "crack",
}


def compute_boxes_union_area(boxes: list[list[float]]) -> float:
    """Computes exact 2D union area of axis-aligned [x1, y1, x2, y2] boxes without double-counting overlaps."""
    valid = [b for b in boxes if b[2] > b[0] and b[3] > b[1]]
    if not valid:
        return 0.0
    if len(valid) == 1:
        b = valid[0]
        return float((b[2] - b[0]) * (b[3] - b[1]))

    xs = sorted({b[0] for b in valid} | {b[2] for b in valid})
    ys = sorted({b[1] for b in valid} | {b[3] for b in valid})
    total = 0.0
    for i in range(len(xs) - 1):
        x_mid = (xs[i] + xs[i + 1]) * 0.5
        dx = xs[i + 1] - xs[i]
        if dx <= 0:
            continue
        for j in range(len(ys) - 1):
            y_mid = (ys[j] + ys[j + 1]) * 0.5
            dy = ys[j + 1] - ys[j]
            if dy <= 0:
                continue
            if any(b[0] <= x_mid <= b[2] and b[1] <= y_mid <= b[3] for b in valid):
                total += dx * dy
    return total


def compute_geometry_factor(cls: str, box_w: float, box_h: float, part_tag: str = "") -> float:
    """
    Adjusts bounding-box area for elongated linear damages.
    - Scratches get stronger reduction (min 0.35 for aspect > 2.5) since thin lines inflate axis-aligned boxes.
    - Non-windshield cracks get a gentler reduction (min 0.70 for aspect > 4.0).
    - Windshield cracks keep 1.0 so long glass cracks are never downgraded by aspect ratio.
    """
    if box_w <= 0 or box_h <= 0:
        return 1.0
    aspect = max(box_w, box_h) / max(1.0, min(box_w, box_h))
    if cls == "scratch":
        if aspect <= 2.5:
            return 1.0
        return max(0.35, min(1.0, 2.5 / aspect))
    if cls == "crack":
        if part_tag == "windshield" or aspect <= 4.0:
            return 1.0
        return max(0.70, min(1.0, 4.0 / aspect))
    return 1.0


def clip_box_to_part(box: list[float], part_box: list[float]) -> list[float] | None:
    """Clips a [x1, y1, x2, y2] damage box to the vehicle-part bounding box."""
    x1 = max(box[0], part_box[0])
    y1 = max(box[1], part_box[1])
    x2 = min(box[2], part_box[2])
    y2 = min(box[3], part_box[3])
    if x2 <= x1 or y2 <= y1:
        return None
    return [x1, y1, x2, y2]


def select_part_primary_damage(
    entries: list[dict],
    part_box: list[float],
    img_area: float,
    part_tag: str = "",
) -> tuple[str, float, str, list[float]]:
    """
    Aggregates same-class boxes via 2D union area clipped to part_box (no overlap double-counting)
    and selects the primary damage class on the part by (severity_rank, confidence) descending.
    """
    p_area = max(1.0, (part_box[2] - part_box[0]) * (part_box[3] - part_box[1]))
    by_class: dict[str, list[dict]] = {}
    for entry in entries:
        by_class.setdefault(entry["class"], []).append(entry)

    best_candidate = None
    best_rank = (-1, -1.0)

    for cls_name, cls_entries in by_class.items():
        clipped = [c for c in (clip_box_to_part(e["box"], part_box) for e in cls_entries) if c is not None]
        if not clipped:
            clipped = [e["box"] for e in cls_entries]
        union_area = compute_boxes_union_area(clipped)
        agg_part_ratio = min(1.0, union_area / p_area)
        agg_area_ratio = union_area / max(1.0, img_area)

        top_entry = max(cls_entries, key=lambda e: e["conf"])
        rep_box = top_entry["box"]
        rep_w = max(0.0, rep_box[2] - rep_box[0])
        rep_h = max(0.0, rep_box[3] - rep_box[1])

        sev, sev_lvl = evaluate_class_severity(
            cls_name,
            top_entry["conf"],
            agg_area_ratio,
            agg_part_ratio,
            rep_w,
            rep_h,
            part_tag=part_tag,
        )
        rank = (sev_lvl, top_entry["conf"])
        if rank > best_rank:
            best_rank = rank
            best_candidate = (cls_name, top_entry["conf"], sev, rep_box)

    return best_candidate


def evaluate_class_severity(
    clean_name: str,
    conf: float,
    area_ratio: float,
    part_ratio: float = 0.0,
    box_w: float = 0.0,
    box_h: float = 0.0,
    part_tag: str = "",
) -> tuple[str, int]:
    """
    Evaluates damage severity (1=minor, 2=moderate, 3=severe) using physical damage extent
    relative to the vehicle part (with geometry adjustment for elongated scratches/cracks)
    and class-specific safety rules. Confidence is never used to escalate small cosmetic damage.
    """
    cls = clean_name.lower().replace(" ", "_")
    base_extent = part_ratio if part_ratio > 0.0 else area_ratio
    effective_extent = base_extent * compute_geometry_factor(cls, box_w, box_h, part_tag=part_tag)

    # 1. Cosmetic surface scratches
    if cls == "scratch":
        if effective_extent >= 0.45:
            sev, lvl = "severe", 3
        elif effective_extent >= 0.15:
            sev, lvl = "moderate", 2
        else:
            sev, lvl = "minor", 1

    # 2. Body panel dents
    elif cls == "dent":
        if effective_extent >= 0.35:
            sev, lvl = "severe", 3
        elif effective_extent >= 0.12:
            sev, lvl = "moderate", 2
        else:
            sev, lvl = "minor", 1

    # 3. Structural / trim cracks
    elif cls == "crack":
        if effective_extent >= 0.25:
            sev, lvl = "severe", 3
        elif effective_extent >= 0.08:
            sev, lvl = "moderate", 2
        else:
            sev, lvl = "minor", 1

    # 4. Safety-critical: shattered glass (impairs visibility / structural integrity)
    elif cls in ("glass_shatter", "shattered_glass"):
        if effective_extent >= 0.20:
            sev, lvl = "severe", 3
        elif effective_extent < 0.04 and conf < 0.35:
            sev, lvl = "minor", 1
        else:
            sev, lvl = "moderate", 2

    # 5. Safety-critical: broken lamps & flat tires (road safety / drivability)
    elif cls in ("lamp_broken", "broken_lamp", "tire_flat", "flat_tire"):
        severe_thresh = 0.25 if cls in ("tire_flat", "flat_tire") else 0.30
        if effective_extent >= severe_thresh:
            sev, lvl = "severe", 3
        elif effective_extent < 0.05 and conf < 0.35:
            sev, lvl = "minor", 1
        else:
            sev, lvl = "moderate", 2

    # 6. Fallback for unexpected classes
    else:
        if effective_extent >= 0.35:
            sev, lvl = "severe", 3
        elif effective_extent >= 0.12:
            sev, lvl = "moderate", 2
        else:
            sev, lvl = "minor", 1

    # Low-confidence guard: noisy low-confidence detections should not trigger severe
    if lvl == 3 and conf < 0.25:
        return "moderate", 2

    return sev, lvl

# ImageNet vehicle and part verification classes
CAR_RELATED_IMAGENET_CLASSES = {
    "convertible", "sports_car", "racer", "cab", "limousine", "jeep",
    "pickup", "minivan", "ambulance", "police_van", "moving_van",
    "garbage_truck", "fire_engine", "beach_wagon", "station_wagon",
    "tow_truck", "trailer_truck", "car", "motor_vehicle", "automobile",
    "passenger_car", "recreational_vehicle", "half_track", "tank", "snowplow",
    "forklift", "tractor", "go-kart", "golfcart", "moped", "motor_scooter", "motorcycle",
    "car_wheel", "car_mirror", "grille", "radiator_grille", "disk_brake", "car_seat", "seat_belt",
    "bumper", "dashboard", "radiator", "shield", "steel_drum", "crash_helmet", "plate"
}

CAR_RELATED_KEYWORDS = [
    "car", "vehic", "truck", "auto", "grille", "brake", "bumper",
    "dashboard", "wheel", "tire", "radiator", "hood", "fender", "door",
    "windshield", "headlight", "taillight", "mirror", "seat", "shield", "metal", "chassis",
    "convertible", "cab", "wagon", "van", "jeep", "pickup", "motor", "iron", "tray", "drum", "plate"
]

NON_CAR_KEYWORDS = [
    # Animals & nature
    "dog", "cat", "bird", "fish", "horse", "cow", "sheep", "pig", "bear", "lion", "tiger",
    "rabbit", "monkey", "elephant", "frog", "reptile", "insect", "spider", "snake", "lizard",
    "retriever", "terrier", "spaniel", "hound", "poodle", "bulldog", "shepherd", "pug", "chihuahua",
    "tabby", "siamese", "persian",
    # Food & drinks
    "pizza", "burger", "sandwich", "hotdog", "bagel", "banana", "apple", "bread", "cake", "ice_cream", "soup",
    # People & clothing
    "groom", "gown", "dress", "suit", "uniform", "jersey", "wig", "skirt", "shoe", "boot", "sandal",
    "bikini", "brassiere", "diaper", "pajama", "swimming_trunks",
    # Household & indoor furnishings
    "sofa", "couch", "pillow", "quilt", "toilet", "microwave", "toaster", "laptop", "cellular_telephone"
]

# 1. Load Primary YOLO damage detection model (trained.pt)
yolo_model = None
yolo_model_path = None

if HAS_ULTRALYTICS:
    path = os.path.join(os.path.dirname(__file__), "trained.pt")
    if os.path.exists(path) and os.path.getsize(path) > 100000:  # Ignore LFS pointer text files (< 100KB)
        try:
            yolo_model = YOLO(path)
            yolo_model_path = path
            print("[DamageService] Primary YOLO damage model loaded successfully from trained.pt.")
        except Exception as e:
            print(f"Error loading YOLO model from trained.pt: {e}")

# 1b. Load YOLO Car Parts Segmentation Model (Layer 2)
parts_model = None
parts_model_path = None

if HAS_ULTRALYTICS:
    p_path = os.path.join(os.path.dirname(__file__), "parts_segmentation.pt")
    if os.path.exists(p_path) and os.path.getsize(p_path) > 100000:
        try:
            parts_model = YOLO(p_path)
            parts_model_path = p_path
            print(f"[DamageService] Car parts YOLO segmentation model loaded successfully from parts_segmentation.pt.")
        except Exception as e:
            print(f"Error loading car parts model: {e}")

# 33-class mapping from parts_segmentation.pt to ResQDrive PartTag enum and UI labels
PART_CLASS_MAPPING = {
    "front-bumper": ("front_bumper", "Front Bumper"),
    "back-bumper": ("rear_bumper", "Rear Bumper"),
    "hood": ("bonnet", "Bonnet / Hood"),
    "grille": ("front_bumper", "Front Grille / Bumper"),
    "trunk": ("rear_bumper", "Rear Bumper / Trunk"),
    "left_front-door": ("front_door", "Front Left Door"),
    "right_front-door": ("front_door", "Front Right Door"),
    "left_back-door": ("rear_door", "Rear Left Door"),
    "right_back-door": ("rear_door", "Rear Right Door"),
    "left_headlight": ("headlight", "Left Headlight"),
    "right_headlight": ("headlight", "Right Headlight"),
    "left_tail-light": ("taillight", "Left Taillight"),
    "right_tail-light": ("taillight", "Right Taillight"),
    "left_mirror": ("left_mirror", "Left Side Mirror"),
    "right_mirror": ("right_mirror", "Right Side Mirror"),
    "windshield": ("windshield", "Windshield"),
    "back-windshield": ("windshield", "Rear Windshield"),
    "left_front-window": ("windshield", "Left Front Window"),
    "right_front-window": ("windshield", "Right Front Window"),
    "left_back-window": ("windshield", "Left Rear Window"),
    "right_back-window": ("windshield", "Right Rear Window"),
    "left_fender": ("front_fender", "Left Front Fender"),
    "right_fender": ("front_fender", "Right Front Fender"),
    "left_quarter-panel": ("rear_quarter_panel", "Left Quarter Panel"),
    "right_quarter-panel": ("rear_quarter_panel", "Right Quarter Panel"),
    "left_rocker-panel": ("rear_quarter_panel", "Left Rocker Panel"),
    "right_rocker-panel": ("rear_quarter_panel", "Right Rocker Panel"),
    "roof": ("roof", "Roof Panel"),
    "left_front-wheel": ("tire", "Front Left Wheel / Tire"),
    "right_front-wheel": ("tire", "Front Right Wheel / Tire"),
    "left_back-wheel": ("tire", "Rear Left Wheel / Tire"),
    "right_back-wheel": ("tire", "Rear Right Wheel / Tire"),
    "license-plate": ("front_bumper", "Front Bumper / Plate"),
}


def find_overlapping_part(damage_box: list, part_detections: list) -> tuple[str, str]:
    """
    Computes spatial intersection between a damage bounding box and all detected car parts.
    Uses composite score of damage coverage ratio, IoU, and center-point containment.
    Returns: (part_tag, part_label)
    """
    if not part_detections:
        return "other", "Vehicle Body"

    dx1, dy1, dx2, dy2 = damage_box
    d_area = max(1.0, (dx2 - dx1) * (dy2 - dy1))
    dcx = (dx1 + dx2) / 2.0
    dcy = (dy1 + dy2) / 2.0

    best_part = None
    best_score = -1.0

    for part in part_detections:
        px1, py1, px2, py2 = part["box"]
        p_area = max(1.0, (px2 - px1) * (py2 - py1))

        ix1 = max(dx1, px1)
        iy1 = max(dy1, py1)
        ix2 = min(dx2, px2)
        iy2 = min(dy2, py2)

        iw = max(0.0, ix2 - ix1)
        ih = max(0.0, iy2 - iy1)
        intersection = iw * ih

        # Damage coverage ratio (how much of the damage is inside the part box)
        coverage = intersection / d_area
        # Intersection over Union
        union = d_area + p_area - intersection
        iou = intersection / max(1.0, union)
        # Center inside
        center_inside = (px1 <= dcx <= px2) and (py1 <= dcy <= py2)

        score = (coverage * 0.5) + (iou * 0.3) + (0.3 if center_inside else 0.0) + (part["confidence"] * 0.1)

        if score > best_score:
            best_score = score
            best_part = part

    if best_part and best_score >= 0.05:
        return best_part["part_tag"], best_part["label"]
    elif part_detections:
        highest = max(part_detections, key=lambda p: p["confidence"])
        return highest["part_tag"], highest["label"]

    return "other", "Vehicle Body"


# 2. Standby TFLite damage classifier (Removed - superseded by YOLO trained.pt)
interpreter = None
input_details = None
output_details = None

# 3. Load MobileNetV2 ImageNet Car-Verification Gate at startup
verification_model = None
if HAS_TENSORFLOW:
    try:
        print("Loading MobileNetV2 ImageNet model for car-verification gate...")
        verification_model = MobileNetV2(weights="imagenet")
        print("MobileNetV2 car-verification gate model loaded successfully.")
    except Exception as e:
        print(f"Error loading MobileNetV2 verification model: {e}")


def is_likely_a_car(img: Image.Image) -> tuple[bool, bool]:
    """
    Car-Verification Gate: Inspects photo with MobileNetV2 ImageNet classifier.
    Returns: (is_car_confirmed, is_definitely_non_car)
    """
    if verification_model is None:
        return True, False

    try:
        img_resized = img.resize((224, 224))
        img_array = np.array(img_resized, dtype=np.float32)
        img_batch = np.expand_dims(img_array, axis=0)
        preprocessed = preprocess_input(img_batch.copy())

        preds = verification_model.predict(preprocessed, verbose=0)
        decoded = decode_predictions(preds, top=25)[0]

        top_5_summary = ", ".join([f"{c} ({s:.2f})" for _, c, s in decoded[:5]])
        print(f"[Car Verification Gate] ImageNet top predictions: {top_5_summary}")

        # 1. Whole vehicle or automotive part match
        for _, class_name, score in decoded:
            clean_name = class_name.lower().strip()
            if clean_name in CAR_RELATED_IMAGENET_CLASSES and float(score) >= 0.015:
                print(f"[Car Verification Gate] Verified as car/part: {clean_name} ({score:.4f})")
                return True, False

        for _, class_name, score in decoded:
            clean_name = class_name.lower().strip()
            if any(k in clean_name for k in CAR_RELATED_KEYWORDS) and float(score) >= 0.015:
                print(f"[Car Verification Gate] Verified via keyword match: {clean_name} ({score:.4f})")
                return True, False

        # 2. Definite non-car match (people, pets, food, indoor furniture)
        top_class = decoded[0][1].lower().strip()
        top_score = float(decoded[0][2])
        if top_score >= 0.25 and any(k in top_class for k in NON_CAR_KEYWORDS):
            print(f"[Car Verification Gate] Confirmed non-vehicle subject: {top_class} ({top_score:.4f})")
            return False, True

        # 3. Macro / close-up crop of vehicle body (e.g. dent on sheet metal, scratch on door)
        print(f"[Car Verification Gate] Ambiguous/close-up crop. Deferring validation to damage model.")
        return False, False
    except Exception as e:
        print(f"[Car Verification Gate] Error during verification: {e}")
        return True, False


@app.get("/health")
def health():
    active_model = "yolo_pt" if yolo_model is not None else "none"
    return {
        "status": "ok",
        "active_damage_model": active_model,
        "yolo_model_loaded": yolo_model is not None,
        "parts_model_loaded": parts_model is not None,
        "car_verification_gate_loaded": verification_model is not None,
    }


@app.post("/predict")
async def predict(file: UploadFile = File(...)):
    if yolo_model is None:
        raise HTTPException(status_code=500, detail="No damage assessment model (trained.pt) is loaded on server.")

    if not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File must be an image.")

    try:
        start_time = time.time()

        image_bytes = await file.read()
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")

        # 1. Car-Verification Gate Check (Layer 1)
        is_car_confirmed, is_definitely_non_car = is_likely_a_car(img)

        if is_definitely_non_car:
            raise HTTPException(
                status_code=400,
                detail="This doesn't appear to be a photo of a vehicle. Please upload a clear photo of the damaged vehicle or damaged car part."
            )

        # 2. Car Parts Detection / Segmentation (Layer 2)
        detected_parts = []
        if parts_model is not None:
            try:
                parts_results = parts_model.predict(img, conf=0.15, verbose=False)
                p_boxes = parts_results[0].boxes
                if len(p_boxes) > 0:
                    for pb in p_boxes:
                        p_cls_id = int(pb.cls[0].item())
                        p_name = parts_model.names[p_cls_id]
                        p_conf = float(pb.conf[0].item())
                        p_xyxy = pb.xyxy[0].tolist()

                        p_tag, p_label = PART_CLASS_MAPPING.get(p_name, ("other", p_name.replace("-", " ").title()))
                        detected_parts.append({
                            "raw_name": p_name,
                            "part_tag": p_tag,
                            "label": p_label,
                            "confidence": round(p_conf, 4),
                            "box": [round(c, 2) for c in p_xyxy],
                        })
                    # If vehicle parts are identified with good confidence, confirm vehicle presence
                    if any(p["confidence"] >= 0.20 for p in detected_parts):
                        is_car_confirmed = True
            except Exception as pe:
                print(f"[DamageService] Car parts detection warning: {pe}")

        # 3. Primary YOLO Damage Detection (Layer 3 — Multi-Part Assessment)
        if yolo_model is not None:
            results = yolo_model.predict(img, conf=0.15, verbose=False)
            boxes = results[0].boxes

            img_w, img_h = img.width, img.height
            img_area = max(1, img_w * img_h)

            detections = []
            all_scores = {cls: 0.0 for cls in ["dent", "scratch", "crack", "glass shatter", "lamp broken", "tire flat"]}
            damaged_parts_by_tag = {}
            part_damage_boxes = {}

            if len(boxes) > 0:
                for box in boxes:
                    cls_id = int(box.cls[0].item())
                    cls_name = yolo_model.names[cls_id]
                    conf = float(box.conf[0].item())
                    xyxy = box.xyxy[0].tolist()  # [x1, y1, x2, y2]

                    raw_clean = cls_name.replace(" ", "_")
                    clean_name = NORMALIZE_DAMAGE_TYPE.get(raw_clean, raw_clean)
                    all_scores[clean_name] = max(all_scores.get(clean_name, 0.0), round(conf, 4))

                    # Calculate Bounding Box Area Ratio (Damage Area vs Full Image Area)
                    box_w = max(0.0, xyxy[2] - xyxy[0])
                    box_h = max(0.0, xyxy[3] - xyxy[1])
                    box_area = box_w * box_h
                    area_ratio = round(box_area / img_area, 4)

                    # Determine overlapping car part for this damage box
                    best_part = None
                    best_overlap = 0.0
                    for part in detected_parts:
                        px1, py1, px2, py2 = part["box"]
                        dx1, dy1, dx2, dy2 = xyxy
                        ix1, iy1, ix2, iy2 = max(dx1, px1), max(dy1, py1), min(dx2, px2), min(dy2, py2)
                        iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
                        intersection = iw * ih
                        d_area = max(1.0, (dx2 - dx1) * (dy2 - dy1))
                        coverage = intersection / d_area
                        if coverage > best_overlap:
                            best_overlap = coverage
                            best_part = part

                    # Filter out background false positives (e.g. graffiti on walls, building windows)
                    matched_tag = best_part["part_tag"] if (best_part and best_overlap >= 0.10) else "other"
                    matched_label = best_part["label"] if (best_part and best_overlap >= 0.10) else "Other"

                    part_ratio = 0.0
                    p_area = 0.0
                    if best_part:
                        px1, py1, px2, py2 = best_part["box"]
                        p_area = max(1.0, (px2 - px1) * (py2 - py1))
                        part_ratio = min(1.0, box_area / p_area)

                    # Dynamic Area Ratio & Geometry Evaluation
                    det_sev, sev_level = evaluate_class_severity(
                        clean_name, conf, area_ratio, part_ratio, box_w, box_h, part_tag=matched_tag
                    )

                    if matched_tag != "other":
                        detections.append({
                            "class": clean_name,
                            "confidence": round(conf, 4),
                            "area_ratio": area_ratio,
                            "severity": det_sev,
                            "box": [round(c, 2) for c in xyxy],
                            "part_tag": matched_tag,
                            "part_label": matched_label,
                        })

                        part_damage_boxes.setdefault(matched_tag, []).append({
                            "class": clean_name,
                            "conf": conf,
                            "box": xyxy,
                            "part_box": best_part["box"],
                            "part_label": matched_label,
                        })

                # Select primary damage per part by (severity_rank, confidence) with overlap-safe union area
                for tag, entries in part_damage_boxes.items():
                    win_cls, win_conf, win_sev, win_box = select_part_primary_damage(
                        entries, entries[0]["part_box"], img_area, part_tag=tag
                    )
                    damaged_parts_by_tag[tag] = {
                        "part_tag": tag,
                        "part_label": entries[0]["part_label"],
                        "damage_type": win_cls,
                        "confidence": round(win_conf, 4),
                        "severity": win_sev,
                        "box": [round(c, 2) for c in win_box],
                    }

            # Pass 2: Fast targeted part-level inspection for candidate panels
            # (Recovers damages on panels that were downsampled during full-canvas inference)
            key_panel_tags = {
                "front_bumper", "rear_bumper", "bonnet", "front_door",
                "rear_door", "front_fender", "rear_quarter_panel",
                "headlight", "taillight", "windshield"
            }
            inspected_tags = set()
            candidate_parts = [
                p for p in detected_parts 
                if p["part_tag"] in key_panel_tags and p["part_tag"] not in damaged_parts_by_tag
            ]
            candidate_parts.sort(key=lambda p: p["confidence"], reverse=True)

            for part in candidate_parts:
                tag = part["part_tag"]
                if tag in inspected_tags or tag in damaged_parts_by_tag:
                    continue
                inspected_tags.add(tag)
                if len(inspected_tags) > 4:
                    break

                p_box = [int(c) for c in part["box"]]
                crop_box = (max(0, p_box[0] - 10), max(0, p_box[1] - 10), min(img_w, p_box[2] + 10), min(img_h, p_box[3] + 10))
                crop = img.crop(crop_box)
                if crop.width > 25 and crop.height > 25:
                    try:
                        crop_res = yolo_model.predict(crop, conf=0.18, verbose=False)
                        if len(crop_res[0].boxes) > 0:
                            offset_x, offset_y = crop_box[0], crop_box[1]
                            crop_entries = []
                            for cb in crop_res[0].boxes:
                                raw_name = yolo_model.names[int(cb.cls[0].item())].replace(" ", "_")
                                cb_cls = NORMALIZE_DAMAGE_TYPE.get(raw_name, raw_name)
                                cb_conf = float(cb.conf[0].item())
                                cx1, cy1, cx2, cy2 = cb.xyxy[0].tolist()
                                orig_box = [cx1 + offset_x, cy1 + offset_y, cx2 + offset_x, cy2 + offset_y]
                                crop_entries.append({
                                    "class": cb_cls,
                                    "conf": cb_conf,
                                    "box": orig_box,
                                })
                                all_scores[cb_cls] = max(all_scores.get(cb_cls, 0.0), round(cb_conf, 4))

                            c_cls, c_conf, c_sev, _ = select_part_primary_damage(
                                crop_entries, part["box"], img_area, part_tag=tag
                            )

                            damaged_parts_by_tag[tag] = {
                                "part_tag": tag,
                                "part_label": part["label"],
                                "damage_type": c_cls,
                                "confidence": round(c_conf, 4),
                                "severity": c_sev,
                                "box": [round(c, 2) for c in part["box"]],
                            }
                    except Exception:
                        pass

            damaged_parts_list = list(damaged_parts_by_tag.values())
            # Sort by severity (severe > moderate > minor), then confidence
            damaged_parts_list.sort(
                key=lambda x: (3 if x["severity"] == "severe" else (2 if x["severity"] == "moderate" else 1), x["confidence"]),
                reverse=True
            )

            if not damaged_parts_list:
                if not is_car_confirmed:
                    raise HTTPException(
                        status_code=400,
                        detail="This doesn't appear to be a photo of a vehicle or vehicle damage. Please upload a clear photo of the damaged vehicle."
                    )
                best_confidence = 0.20
                best_damage_type = "dent"
                best_severity = "minor"
                primary_part_tag = "other"
                primary_part_label = "Vehicle Body"
            else:
                top_part = damaged_parts_list[0]
                primary_part_tag = top_part["part_tag"]
                primary_part_label = top_part["part_label"]
                best_damage_type = top_part["damage_type"]
                best_confidence = top_part["confidence"]
                best_severity = top_part["severity"]

            low_confidence_warning = True if best_confidence < 0.30 else False
            inference_time_ms = int((time.time() - start_time) * 1000)

            return {
                "damage_type": best_damage_type,
                "confidence": round(best_confidence, 4),
                "severity": best_severity,
                "detected_part": primary_part_tag,
                "detected_part_label": primary_part_label,
                "damaged_parts": damaged_parts_list,
                "total_damaged_parts_count": len(damaged_parts_list),
                "detected_parts": detected_parts,
                "inference_time_ms": inference_time_ms,
                "all_scores": all_scores,
                "low_confidence_warning": low_confidence_warning,
                "detections": detections,
                "model_used": "yolo_pt",
            }

        # If YOLO did not produce an outcome
        raise HTTPException(
            status_code=500,
            detail="YOLO damage assessment model is not available or failed to produce inferences."
        )

    except HTTPException as he:
        raise he
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Inference execution failed: {str(e)}")
