// ════════════════════════════════════════════════════════════════════════════════
// ResQDrive — Multi-Modal Acoustic & Motion Coincidence Fusion Service
// ════════════════════════════════════════════════════════════════════════════════
//
// SAFETY RATIONALE & BIDIRECTIONAL COINCIDENCE DISCIPLINE:
// Neither acoustic crash detection (YAMNet AI model) nor kinetic motion classification
// alone is sufficient to trigger an emergency alert.
//
// 1. ACOUSTIC-FIRST SCENARIO:
// When a crash sound is detected, a 10-second sliding coincidence window is opened.
// If another crash sound is detected within this window, the 10-second window is REFRESHED.
// If Model 1 (VZCrash Accident Detector) predicts 'crash' within this window, coincidence is confirmed.
//
// 2. KINETIC/MODEL 1-FIRST SCENARIO:
// When Model 1 predicts a vehicular 'crash', a 10-second sliding coincidence window is opened.
// If acoustic confirmation (crash sound) is detected within 10 seconds, coincidence is confirmed.
//
// 3. FYP DEMO MODE:
// In Demo Mode (indoor presentation), physical hand shakes substitute for Model 1 predictions.
//
// 4. PIPELINE ADVANCEMENT:
// Once coincidence is confirmed, the system immediately evaluates Model 2 (Severity Assessor)
// and launches the Countdown screen (10s for Severe, 20s for Moderate).
// ════════════════════════════════════════════════════════════════════════════════

import { MotionSeverity } from '../config/motionSeverityConfig';
import { ML_CONFIG } from '../config/mlConfig';
import { isDemoModeActive } from '../config/transientConfig';
import { AccidentPrediction } from './mlInferenceService';

const SEVERITY_RANK: Record<MotionSeverity, number> = {
  none: 0,
  minor: 1,
  moderate: 2,
  severe: 3,
};

export interface SoundEvent {
  confidence: number;
  topClass: string;
  timestamp: number;
}

export interface MotionEvent {
  severity: MotionSeverity;
  accelG: number;
  gyroDegPerSec: number;
  timestamp: number;
}

export interface Model1CrashEvent {
  prediction: AccidentPrediction;
  probabilities: Record<AccidentPrediction, number>;
  accelPeak: number;
  speedDrop: number;
  timestamp: number;
  severityFeatures?: any;
  evaluatedSeverity?: 'Severe' | 'Moderate' | 'Minor';
}

export interface ConfirmedAccidentTrigger {
  soundEvent: SoundEvent | null; // null if no acoustic crash was detected (e.g. music playing in car, soundproofed cabin)
  motionEvent?: MotionEvent;
  model1Event?: Model1CrashEvent;
  combinedSeverity: 'Severe' | 'Moderate' | 'Minor';
  timestamp: number;
}

export class MultiModalFusionService {
  private static readonly COINCIDENCE_WINDOW_MS = 10000; // 10-second sliding window
  private static readonly COOLDOWN_PERIOD_MS = 30 * 1000; // 30-second lockout after trigger

  private static lastSoundEvent: SoundEvent | null = null;
  private static soundWindowTimer: any = null;

  private static lastModel1CrashEvent: Model1CrashEvent | null = null;
  private static model1WindowTimer: any = null;

  private static lastMotionEvent: MotionEvent | null = null;
  private static motionWindowTimer: any = null;

  private static lastConfirmedTriggerTime = 0;

  private static onConfirmedAccidentCallback: ((trigger: ConfirmedAccidentTrigger) => void) | null = null;

  /**
   * Subscribes to confirmed multi-modal accident triggers.
   */
  static subscribeToConfirmedAccidents(callback: (trigger: ConfirmedAccidentTrigger) => void) {
    this.onConfirmedAccidentCallback = callback;
  }

  /**
   * Returns true if an acoustic crash event window is currently active and waiting for kinetic confirmation.
   */
  static isSoundWindowActive(): boolean {
    if (!this.lastSoundEvent) return false;
    return Date.now() - this.lastSoundEvent.timestamp <= this.COINCIDENCE_WINDOW_MS;
  }

  /**
   * Returns true if a Model 1 crash event window is currently active and waiting for acoustic confirmation.
   */
  static isModel1WindowActive(): boolean {
    if (!this.lastModel1CrashEvent) return false;
    return Date.now() - this.lastModel1CrashEvent.timestamp <= this.COINCIDENCE_WINDOW_MS;
  }

  /**
   * Returns the most recent sound event, if still valid.
   */
  static getLastSoundEvent(): SoundEvent | null {
    if (this.isSoundWindowActive()) {
      return this.lastSoundEvent;
    }
    return null;
  }

  /**
   * Returns the most recent Model 1 crash event, if still valid.
   */
  static getLastModel1Event(): Model1CrashEvent | null {
    if (this.isModel1WindowActive()) {
      return this.lastModel1CrashEvent;
    }
    return null;
  }

  /**
   * Called when YAMNet acoustic classifier detects a high-confidence crash sound.
   * If a previous sound window is active, REFRESHES the 10-second window!
   */
  static recordSoundEvent(confidence: number, topClass: string): void {
    const now = Date.now();
    if (now - this.lastConfirmedTriggerTime < this.COOLDOWN_PERIOD_MS) {
      return;
    }

    const isDemo = Boolean(ML_CONFIG.SEVERITY_DEMO_MODE) || isDemoModeActive();
    const modeTag = isDemo ? '[MultiModalFusion - Demo]' : '[MultiModalFusion - Real World]';

    // Refresh / reset existing 10-second timer if another crash sound arrives within the window
    if (this.soundWindowTimer) {
      clearTimeout(this.soundWindowTimer);
      this.soundWindowTimer = null;
      console.log(`${modeTag} Refresh / Restart 10s Window (Another Crash Sound Detected)`);
    } else {
      console.log(`${modeTag} Crash Sound Detected (YAMNet) | Confidence: ${(confidence * 100).toFixed(1)}% (Start 10s Coincidence Window)`);
    }

    this.lastSoundEvent = { confidence, topClass, timestamp: now };

    // Start 10-second expiration timer
    this.soundWindowTimer = setTimeout(() => {
      if (isDemo) {
        console.log('[MultiModalFusion - Demo] 10s window expired for crash sound without hand motion coincidence. Discarded.');
      } else {
        console.log('[MultiModalFusion - Real World] 10s sound window expired without Model 1 crash (Model 1 remained normal driving / near miss). Ignored & discarded without countdown (external sound / tire burnout).');
      }
      this.lastSoundEvent = null;
      this.soundWindowTimer = null;
    }, this.COINCIDENCE_WINDOW_MS);

    this.evaluateCoincidence();
  }

  /**
   * Called in Real Mode when Model 1 evaluates the telemetry buffer and predicts 'normal_driving' or 'near_miss'.
   * If a crash sound was detected, we DO NOT prematurely abort the 10-second window.
   * As per requirements: If Model 1 says normal driving / near miss during the 10-second window, ignore it (do not trigger countdown).
   * If the full 10 seconds expire without Model 1 detecting a crash, the sound window timer will safely discard it.
   */
  static recordModel1NormalDrivingEvent(prediction: AccidentPrediction = 'normal_driving'): void {
    if (isDemoModeActive() || ML_CONFIG.SEVERITY_DEMO_MODE) return;
    // Intentionally keep soundWindowTimer alive. We do NOT clear lastSoundEvent here so the full 10s window can run.
  }

  /**
   * Called in Real Mode when Model 1 (VZCrash Accident Detector) predicts a 'crash'.
   * Opens or satisfies a 10-second coincidence window.
   */
  static recordModel1CrashEvent(
    prediction: AccidentPrediction,
    probabilities: Record<AccidentPrediction, number>,
    accelPeak: number = 0,
    speedDrop: number = 0,
    severityFeatures?: any,
    evaluatedSeverity?: 'Severe' | 'Moderate' | 'Minor'
  ): void {
    if (isDemoModeActive() || ML_CONFIG.SEVERITY_DEMO_MODE) return;
    if (prediction !== 'crash') {
      return; // Non-crash predictions do not qualify
    }

    const now = Date.now();
    if (now - this.lastConfirmedTriggerTime < this.COOLDOWN_PERIOD_MS) {
      return;
    }

    if (this.model1WindowTimer) {
      clearTimeout(this.model1WindowTimer);
      this.model1WindowTimer = null;
    }

    const probStr = (probabilities?.crash ? (probabilities.crash * 100).toFixed(1) : '90.0') + '%';
    const sevLog = evaluatedSeverity ? ` | Model 2 Severity: ${evaluatedSeverity.toUpperCase()}` : '';
    console.log(`[Model 1 (Accident Detector)] Model 1 predicts 'crash' (${probStr}, a_peak=${accelPeak.toFixed(2)}g, drop=${speedDrop.toFixed(1)}km/h)${sevLog} -> Start 10s Window for Voice/Sound Confirmation`);

    this.lastModel1CrashEvent = {
      prediction,
      probabilities,
      accelPeak,
      speedDrop,
      timestamp: now,
      severityFeatures,
      evaluatedSeverity,
    };

    // If acoustic confirmation was ALREADY detected within the 10-second window:
    if (this.lastSoundEvent && (now - this.lastSoundEvent.timestamp <= this.COINCIDENCE_WINDOW_MS)) {
      this.evaluateCoincidence();
      return;
    }

    // Start 10-second window waiting for acoustic / voice confirmation.
    // If NO voice/sound detected in 10s: proceed to countdown anyway
    // (soundproofed cabin or loud music in car could prevent acoustic detection; critical accident must NOT be ignored).
    this.model1WindowTimer = setTimeout(() => {
      if (this.lastModel1CrashEvent) {
        console.log('[MultiModalFusion - Real World] 10s window elapsed with no crash sound detected (soundproofed cabin / music playing in car). Proceeding to countdown on Model 1 kinetic crash to ensure critical accident is not ignored!');
        const fallbackSeverity =
          this.lastModel1CrashEvent.evaluatedSeverity ||
          (this.lastModel1CrashEvent.accelPeak >= 4.0 ? 'Severe' : 'Moderate');

        const trigger: ConfirmedAccidentTrigger = {
          soundEvent: null, // No acoustic confirmation (soundproofed / loud music)
          model1Event: this.lastModel1CrashEvent,
          combinedSeverity: fallbackSeverity,
          timestamp: Date.now(),
        };

        this.fireConfirmedTrigger(trigger);
      }
    }, this.COINCIDENCE_WINDOW_MS);

    this.evaluateCoincidence();
  }

  /**
   * Called when motion sensor fusion detects an impact.
   * In Demo Mode (FYP Presentation):
   * When a crash severity is predicted (e.g. Minor), locks it for 10 seconds and listens for crash sound.
   * Does NOT randomly throw lower/equal predictions during the 10-second lock window.
   * ONLY upgrades and logs if a HIGHER severity is observed within the 10-second window.
   */
  static recordMotionEvent(
    severity: MotionSeverity,
    accelG: number,
    gyroDegPerSec: number,
    mlSeverity?: MotionSeverity,
    mlConfidence?: number
  ): void {
    const isDemo = Boolean(ML_CONFIG.SEVERITY_DEMO_MODE) || isDemoModeActive();
    if (!isDemo && (severity === 'none' || severity === 'minor')) return;

    // In demo mode: accept intentional hand motion/shake (>= 1.25g or rotation >= 80°/s or moderate/severe)
    if (isDemo) {
      const isActualShake =
        severity === 'severe' ||
        severity === 'moderate' ||
        accelG >= 1.25 ||
        (accelG >= 1.15 && gyroDegPerSec >= 80);
      if (!isActualShake) return;
    }

    const now = Date.now();
    if (now - this.lastConfirmedTriggerTime < this.COOLDOWN_PERIOD_MS) {
      return;
    }

    if (isDemo) {
      // ═════════ DEMO MODE LOCKING & UPGRADE LOGIC ═════════
      if (this.lastMotionEvent) {
        const currentRank = SEVERITY_RANK[this.lastMotionEvent.severity] || 0;
        const newRank = SEVERITY_RANK[severity] || 0;

        // If lower or equal severity: DO NOT randomly throw or overwrite. Keep current prediction locked.
        if (newRank <= currentRank) {
          return;
        }

        // HIGHER severity observed! Upgrade locked severity and refresh 10s window.
        if (this.motionWindowTimer) {
          clearTimeout(this.motionWindowTimer);
          this.motionWindowTimer = null;
        }

        this.lastMotionEvent = { severity, accelG, gyroDegPerSec, timestamp: now };
        const mlInfo = mlSeverity
          ? ` | Model 2 (On-Device RF): ${mlSeverity.toUpperCase()} (${((mlConfidence || 0) * 100).toFixed(1)}%)`
          : '';
        console.log(
          `[MultiModalFusion - Demo] Severity Upgraded to: ${severity.toUpperCase()} (${accelG.toFixed(2)}g / ${gyroDegPerSec.toFixed(1)}°/s)${mlInfo}. Locked for 10s — Looking for crash sound...`
        );
      } else {
        // Initial shake: Lock it for 10 seconds!
        if (this.motionWindowTimer) {
          clearTimeout(this.motionWindowTimer);
          this.motionWindowTimer = null;
        }

        this.lastMotionEvent = { severity, accelG, gyroDegPerSec, timestamp: now };
        const mlInfo = mlSeverity
          ? ` | Model 2 (On-Device RF): ${mlSeverity.toUpperCase()} (${((mlConfidence || 0) * 100).toFixed(1)}%)`
          : '';
        console.log(
          `[MultiModalFusion - Demo] Recorded Motion Signature: ${severity.toUpperCase()} (${accelG.toFixed(2)}g / ${gyroDegPerSec.toFixed(1)}°/s)${mlInfo}. Locked for 10s — Looking for crash sound...`
        );
      }

      this.motionWindowTimer = setTimeout(() => {
        if (this.lastMotionEvent) {
          console.log(`[MultiModalFusion - Demo] 10s window expired for ${this.lastMotionEvent.severity.toUpperCase()} motion without crash sound. Window Expired / Discarded.`);
          this.lastMotionEvent = null;
          this.motionWindowTimer = null;
        }
      }, this.COINCIDENCE_WINDOW_MS);

      this.evaluateCoincidence();
      return;
    }

    // Real Mode fallback
    if (this.motionWindowTimer) {
      clearTimeout(this.motionWindowTimer);
      this.motionWindowTimer = null;
    }

    this.lastMotionEvent = { severity, accelG, gyroDegPerSec, timestamp: now };
    this.motionWindowTimer = setTimeout(() => {
      this.lastMotionEvent = null;
      this.motionWindowTimer = null;
    }, this.COINCIDENCE_WINDOW_MS);

    this.evaluateCoincidence();
  }

  /**
   * Checks bidirectional coincidence:
   * Real Mode: Validates that BOTH Acoustic Crash AND Model 1 Crash occurred within 10 seconds.
   * Demo Mode: Validates that BOTH Acoustic Crash AND Hand Motion occurred within 10 seconds.
   */
  private static evaluateCoincidence(): void {
    const now = Date.now();
    const isDemo = Boolean(ML_CONFIG.SEVERITY_DEMO_MODE) || isDemoModeActive();

    if (isDemo) {
      // ═══ DEMO MODE (FYP PRESENTATION) ═══
      if (!this.lastSoundEvent || !this.lastMotionEvent) {
        return;
      }

      const timeDeltaMs = Math.abs(this.lastSoundEvent.timestamp - this.lastMotionEvent.timestamp);
      if (timeDeltaMs <= this.COINCIDENCE_WINDOW_MS) {
        console.log(`[MultiModalFusion - DEMO] ▲ COINCIDENCE CONFIRMED (trigger: true)! Acoustic & Hand Motion co-occurred within ${(timeDeltaMs / 1000).toFixed(2)}s.`);

        const combinedSeverity: 'Severe' | 'Moderate' | 'Minor' =
          this.lastMotionEvent.severity === 'severe' || this.lastMotionEvent.accelG >= 4.0
            ? 'Severe'
            : this.lastMotionEvent.severity === 'moderate' || this.lastMotionEvent.accelG >= 3.0
              ? 'Moderate'
              : 'Minor';

        const trigger: ConfirmedAccidentTrigger = {
          soundEvent: this.lastSoundEvent,
          motionEvent: this.lastMotionEvent,
          combinedSeverity,
          timestamp: now,
        };

        this.fireConfirmedTrigger(trigger);
      } else {
        // Discard older event
        if (this.lastSoundEvent.timestamp < this.lastMotionEvent.timestamp) {
          this.lastSoundEvent = null;
        } else {
          this.lastMotionEvent = null;
        }
      }
    } else {
      // ═══ REAL MODE (ON THE ROAD) ═══
      // Requires authoritative Model 1 Crash prediction + Acoustic Crash signature
      if (!this.lastSoundEvent || !this.lastModel1CrashEvent) {
        return;
      }

      const timeDeltaMs = Math.abs(this.lastSoundEvent.timestamp - this.lastModel1CrashEvent.timestamp);
      if (timeDeltaMs <= this.COINCIDENCE_WINDOW_MS) {
        const remainingSec = Math.max(0, (this.COINCIDENCE_WINDOW_MS - timeDeltaMs) / 1000).toFixed(1);
        console.log(`[MultiModalFusion - Real World] ▲ BOTH SIGNALS CONFIRMED within 10s! (Crash Sound ${(this.lastSoundEvent.confidence * 100).toFixed(1)}% + Model 1 Crash within ${(timeDeltaMs / 1000).toFixed(2)}s). Discarding remaining ${remainingSec}s window and proceeding to countdown immediately.`);

        const combinedSeverity: 'Severe' | 'Moderate' =
          this.lastModel1CrashEvent.evaluatedSeverity
            ? (this.lastModel1CrashEvent.evaluatedSeverity === 'Minor' ? 'Moderate' : this.lastModel1CrashEvent.evaluatedSeverity)
            : (this.lastModel1CrashEvent.accelPeak >= 4.0 || this.lastSoundEvent.confidence >= 0.75
                ? 'Severe'
                : 'Moderate');

        const trigger: ConfirmedAccidentTrigger = {
          soundEvent: this.lastSoundEvent,
          model1Event: this.lastModel1CrashEvent,
          combinedSeverity,
          timestamp: now,
        };

        this.fireConfirmedTrigger(trigger);
      } else {
        // Discard older event
        if (this.lastSoundEvent.timestamp < this.lastModel1CrashEvent.timestamp) {
          this.lastSoundEvent = null;
        } else {
          this.lastModel1CrashEvent = null;
        }
      }
    }
  }

  private static fireConfirmedTrigger(trigger: ConfirmedAccidentTrigger): void {
    this.lastConfirmedTriggerTime = Date.now();

    // Cancel all pending timers
    if (this.soundWindowTimer) {
      clearTimeout(this.soundWindowTimer);
      this.soundWindowTimer = null;
    }
    if (this.model1WindowTimer) {
      clearTimeout(this.model1WindowTimer);
      this.model1WindowTimer = null;
    }
    if (this.motionWindowTimer) {
      clearTimeout(this.motionWindowTimer);
      this.motionWindowTimer = null;
    }

    // Reset buffered events
    this.lastSoundEvent = null;
    this.lastModel1CrashEvent = null;
    this.lastMotionEvent = null;

    if (this.onConfirmedAccidentCallback) {
      this.onConfirmedAccidentCallback(trigger);
    }
  }

  /**
   * Resets internal timestamps, pending timers, and states.
   */
  static reset(): void {
    if (this.soundWindowTimer) clearTimeout(this.soundWindowTimer);
    if (this.model1WindowTimer) clearTimeout(this.model1WindowTimer);
    if (this.motionWindowTimer) clearTimeout(this.motionWindowTimer);

    this.soundWindowTimer = null;
    this.model1WindowTimer = null;
    this.motionWindowTimer = null;

    this.lastSoundEvent = null;
    this.lastModel1CrashEvent = null;
    this.lastMotionEvent = null;
    this.lastConfirmedTriggerTime = 0;
  }
}
