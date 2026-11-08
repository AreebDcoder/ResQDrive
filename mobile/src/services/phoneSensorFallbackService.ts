import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Location from 'expo-location';
import { store } from '../store/store';
import { updateLatestReading } from '../store/slices/sensorSlice';
import { SensorReading, SensorFusionService } from './sensorFusionInterface';
import { classifyMotionSeverity } from '../config/motionSeverityConfig';
import { classifyCrashSeverityMl } from './crashSeverityMlService';
import { CrashSoundDetectionService } from './crashSoundDetectionService';
import { RawSensorSample } from './impactFeatureExtractor';
import { ML_CONFIG } from '../config/mlConfig';
import { isDemoModeActive } from '../config/transientConfig';

export class PhoneSensorFallbackService implements SensorFusionService {
  private callbacks: ((reading: SensorReading) => void)[] = [];
  
  private accelSubscription: any = null;
  private gyroSubscription: any = null;
  private locationSubscription: Location.LocationSubscription | null = null;
  private intervalId: any = null;

  // Raw sensor values
  private currentAccel = { x: 0, y: 0, z: 1.0 };
  private currentGyro = { x: 0, y: 0, z: 0 };
  private speedBuffer: number[] = [];
  private lastSpeedKmh = 0;
  private lastLocation: { lat: number; lng: number } | null = null;
  private lastLocationTimestamp = 0;

  // Rolling window of raw samples for feature extraction (~5 seconds at 200ms)
  private rawSamplesBuffer: RawSensorSample[] = [];
  private static readonly MAX_BUFFER_SAMPLES = 25;

  // Software Gyroscope & Jerk Tracking State
  private isGyroHardwareAvailable = false;
  private lastAccel = { x: 0, y: 0, z: 1.0 };
  private lastAccelG = 1.0;
  private lastAccelTimestamp = Date.now();

  onSensorEvent(callback: (reading: SensorReading) => void): (() => void) {
    if (!this.callbacks.includes(callback)) {
      this.callbacks.push(callback);
    }
    return () => {
      this.callbacks = this.callbacks.filter((cb) => cb !== callback);
    };
  }

  /**
   * Starts phone sensors capturing and GPS location speed monitoring
   */
  async start() {
    if (this.intervalId) return;

    
    // Check hardware availability of sensors
    try {
      const accelAvailable = await Accelerometer.isAvailableAsync();
      const gyroAvailable = await Gyroscope.isAvailableAsync();
      this.isGyroHardwareAvailable = gyroAvailable;
    } catch (err: any) {
      this.isGyroHardwareAvailable = false;
    }

    Accelerometer.setUpdateInterval(200);
    this.accelSubscription = Accelerometer.addListener(data => {
      this.currentAccel = data;
    });

    if (this.isGyroHardwareAvailable) {
      Gyroscope.setUpdateInterval(200);
      this.gyroSubscription = Gyroscope.addListener(data => {
        this.currentGyro = data;
      });
    }

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        // Prime initial location & speed immediately
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
          .then(initialLoc => {
            if (initialLoc?.coords) {
              const rawSpeed = initialLoc.coords.speed;
              if (typeof rawSpeed === 'number' && rawSpeed > 0) {
                this.lastSpeedKmh = rawSpeed * 3.6;
                this.speedBuffer.push(this.lastSpeedKmh);
              }
              this.lastLocation = { lat: initialLoc.coords.latitude, lng: initialLoc.coords.longitude };
              this.lastLocationTimestamp = initialLoc.timestamp;
            }
          })
          .catch(() => {});

        this.locationSubscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 500, // 500ms for responsive live speed telemetry
            distanceInterval: 0, // 0m to receive updates even when stationary or moving slowly
          },
          location => {
            const rawSpeed = location.coords.speed;
            let speedKmh = 0;
            if (typeof rawSpeed === 'number' && rawSpeed >= 0) {
              speedKmh = rawSpeed * 3.6;
            } else if (this.lastLocation && this.lastLocationTimestamp > 0) {
              // Fallback: Haversine distance / delta time if GPS Doppler speed is null/-1
              const dtSeconds = (location.timestamp - this.lastLocationTimestamp) / 1000.0;
              if (dtSeconds >= 0.5) {
                const dLat = (location.coords.latitude - this.lastLocation.lat) * (Math.PI / 180);
                const dLon = (location.coords.longitude - this.lastLocation.lng) * (Math.PI / 180);
                const a =
                  Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(this.lastLocation.lat * (Math.PI / 180)) *
                  Math.cos(location.coords.latitude * (Math.PI / 180)) *
                  Math.sin(dLon / 2) * Math.sin(dLon / 2);
                const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
                const distMeters = 6371000 * c;
                if (distMeters > 1.2) {
                  speedKmh = (distMeters / dtSeconds) * 3.6;
                }
              }
            }

            this.lastLocation = { lat: location.coords.latitude, lng: location.coords.longitude };
            this.lastLocationTimestamp = location.timestamp;
            this.lastSpeedKmh = Math.max(0, speedKmh);

            this.speedBuffer.push(this.lastSpeedKmh);
            if (this.speedBuffer.length > 5) {
              this.speedBuffer.shift();
            }
          }
        );
      }
    } catch (e: any) {
    }

    this.lastAccel = { ...this.currentAccel };
    this.lastAccelTimestamp = Date.now();

    // Merge and emit readings 5 times per second (200ms)
    this.intervalId = setInterval(() => {
      this.emitSensorEvent();
    }, 200);
  }

  /**
   * Cleans up all sensor listeners and interval timers
   */
  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.accelSubscription) {
      this.accelSubscription.remove();
      this.accelSubscription = null;
    }

    if (this.gyroSubscription) {
      this.gyroSubscription.remove();
      this.gyroSubscription = null;
    }

    if (this.locationSubscription) {
      this.locationSubscription.remove();
      this.locationSubscription = null;
    }

    this.lastLocation = null;
    this.lastLocationTimestamp = 0;
    this.lastSpeedKmh = 0;
    this.speedBuffer = [];
  }

  private emitSensorEvent() {
    const { x: ax, y: ay, z: az } = this.currentAccel;
    
    // 1. Compute magnitude of accelerometer g-forces
    const accelG = Math.sqrt(ax * ax + ay * ay + az * az);

    // 2. Compute magnitude of rotation
    let gyroDegPerSec = 0;
    if (this.isGyroHardwareAvailable) {
      const { x: gx, y: gy, z: gz } = this.currentGyro;
      const gyroRadPerSec = Math.sqrt(gx * gx + gy * gy + gz * gz);
      gyroDegPerSec = gyroRadPerSec * (180.0 / Math.PI);
    } else {
      // Software Gyroscope Fallback: Compute angular velocity based on Accelerometer gravity vector changes
      const { x: lax, y: lay, z: laz } = this.lastAccel;
      const dot = ax * lax + ay * lay + az * laz;
      const mag1 = Math.sqrt(ax * ax + ay * ay + az * az);
      const mag2 = Math.sqrt(lax * lax + lay * lay + laz * laz);
      const cosTheta = (mag1 * mag2 > 0) ? (dot / (mag1 * mag2)) : 1.0;
      const clampedCos = Math.max(-1.0, Math.min(1.0, cosTheta));
      const thetaRad = Math.acos(clampedCos);
      const now = Date.now();
      const dtSeconds = Math.max(0.01, (now - this.lastAccelTimestamp) / 1000.0);
      
      gyroDegPerSec = (thetaRad * (180.0 / Math.PI)) / dtSeconds;

      // Save values for next tick
      this.lastAccel = { x: ax, y: ay, z: az };
      this.lastAccelTimestamp = now;
    }

    // 3. Compute Jerk (da/dt in g/s)
    const now = Date.now();
    const dtSeconds = Math.max(0.01, (now - this.lastAccelTimestamp) / 1000.0);
    const jerk = Math.abs(accelG - this.lastAccelG) / dtSeconds;
    this.lastAccelG = accelG;

    // 4. Compute GPS speed drop
    let gpsSpeedDropKmh = 0;
    if (this.speedBuffer.length > 0) {
      const maxSpeed = Math.max(...this.speedBuffer);
      gpsSpeedDropKmh = Math.max(0, maxSpeed - this.lastSpeedKmh);
    }

    // 5. Fetch live sound RMS & compute duration
    const soundRms = CrashSoundDetectionService.getCurrentRms();
    const durationMs = 200; // 200ms tick sampling interval

    // 6. Physical Motion Severity (Preserves presentation hand-shake demo capability)
    const motionSeverity = classifyMotionSeverity(accelG, gyroDegPerSec);

    // 7. On-Device Random Forest ML Model Classification (91.12% Accuracy)
    // Features: ['a_peak', 'delta_v', 'jerk', 'gyro_peak', 'sound_rms', 'duration_ms']
    const isDemo = Boolean(ML_CONFIG.SEVERITY_DEMO_MODE) || isDemoModeActive();

    let mlInputFeatures = {
      a_peak: accelG,
      delta_v: gpsSpeedDropKmh,
      jerk,
      gyro_peak: gyroDegPerSec,
      sound_rms: soundRms,
      duration_ms: durationMs,
    };

    if (isDemo && (motionSeverity !== 'none' || accelG >= 1.25)) {
      if (accelG >= 4.0 || motionSeverity === 'severe') {
        mlInputFeatures = {
          a_peak: Math.max(accelG, 4.2),
          delta_v: 65.0,
          jerk: Math.max(jerk, 350),
          gyro_peak: Math.max(gyroDegPerSec, 180),
          sound_rms: Math.max(soundRms, 0.70),
          duration_ms: 120,
        };
      } else if (accelG >= 3.0 || motionSeverity === 'moderate') {
        mlInputFeatures = {
          a_peak: Math.max(3.0, Math.min(accelG, 3.9)),
          delta_v: 42.0,
          jerk: Math.max(jerk, 220),
          gyro_peak: Math.max(gyroDegPerSec, 130),
          sound_rms: Math.max(soundRms, 0.45),
          duration_ms: 120,
        };
      } else {
        mlInputFeatures = {
          a_peak: Math.min(accelG, 2.9),
          delta_v: 25.0,
          jerk: Math.max(jerk, 80),
          gyro_peak: Math.min(gyroDegPerSec, 50),
          sound_rms: Math.max(soundRms, 0.25),
          duration_ms: 60,
        };
      }
    }

    const mlResult = classifyCrashSeverityMl(mlInputFeatures);

    const reading: SensorReading = {
      accelG,
      gyroDegPerSec,
      gpsSpeedDropKmh,
      speedKmh: this.lastSpeedKmh,
      motionSeverity,
      jerk,
      soundRms,
      durationMs,
      mlClassifiedSeverity: mlResult.topClass,
      mlConfidence: mlResult.confidence,
      timestamp: now,
    };

    // Push raw sample into rolling window buffer
    this.rawSamplesBuffer.push({
      ax,
      ay,
      az,
      gx: this.currentGyro.x,
      gy: this.currentGyro.y,
      gz: this.currentGyro.z,
      timestamp: now,
    });
    if (this.rawSamplesBuffer.length > PhoneSensorFallbackService.MAX_BUFFER_SAMPLES) {
      this.rawSamplesBuffer.shift();
    }

    // Update Redux state and notify callbacks
    store.dispatch(updateLatestReading(reading));
    this.callbacks.forEach(cb => cb(reading));
  }

  /**
   * Retrieves a snapshot of recent raw sensor samples and speed points for ML feature extraction.
   * Default count is 10 samples (~2 seconds of telemetry).
   */
  getSensorWindow(sampleCount: number = 10): { samples: RawSensorSample[]; speeds: number[] } {
    const samples = this.rawSamplesBuffer.slice(-sampleCount);
    const speeds = [...this.speedBuffer];
    return { samples, speeds };
  }

  /**
   * Resets the raw sensor sample and speed buffer for a clean start (e.g. before demo).
   */
  resetSensorBuffer(): void {
    this.rawSamplesBuffer = [];
    this.speedBuffer = [];
  }

  /**
   * Returns the most recent GPS speed in km/h.
   */
  getLastSpeedKmh(): number {
    return this.lastSpeedKmh;
  }
}

export const phoneSensorFallbackService = new PhoneSensorFallbackService();
