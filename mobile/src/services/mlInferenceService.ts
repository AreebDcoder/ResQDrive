// ════════════════════════════════════════════════════════════════════════════════
// ResQDrive — Mobile ML Inference Client Service
// ════════════════════════════════════════════════════════════════════════════════

import api from '../api/axios';
import {
  VZCrashAccidentFeatures,
  VZCrashSeverityFeatures,
  validateFeatureRecord,
} from './impactFeatureExtractor';
import { classifyCrashSeverityMl } from './crashSeverityMlService';
import { isDemoModeActive } from '../config/transientConfig';

export type AccidentPrediction = 'crash' | 'near_miss' | 'normal_driving';
export type SeverityPrediction = 'Minor' | 'Moderate' | 'Severe';

export interface AccidentDetectionResponse {
  prediction: AccidentPrediction;
  label_id: number;
  probabilities: Record<AccidentPrediction, number>;
}

export interface SeverityAssessmentResponse {
  severity: SeverityPrediction;
  probabilities: Record<SeverityPrediction, number>;
  features: Record<string, any>;
}

export interface MlHealthResponse {
  status: string;
  accident_model_loaded: boolean;
  severity_model_loaded: boolean;
  accident_features: string[];
  severity_features: string[];
}

export class MlInferenceService {
  /**
   * Model 1 — VZCrash Accident Detection
   * Evaluates the 17 IMU and speed features (disabled in Demo Mode).
   */
  static async detectAccident(features: VZCrashAccidentFeatures): Promise<AccidentDetectionResponse | null> {
    if (isDemoModeActive()) {
      return null;
    }

    if (!validateFeatureRecord(features)) {
      console.warn('[AccidentDetection] Validation failed: invalid feature vector. Aborting inference.');
      return null;
    }

    // Clean payload to guarantee strictly the 17 finite features expected by Model 1
    const payload = {
      accel_peak: Number(features.accel_peak) || 0,
      accel_mean: Number(features.accel_mean) || 0,
      accel_std: Number(features.accel_std) || 0,
      accel_rms: Number(features.accel_rms) || 0,
      jerk_peak: Number(features.jerk_peak) || 0,
      jerk_mean: Number(features.jerk_mean) || 0,
      jerk_std: Number(features.jerk_std) || 0,
      gyro_peak: Number(features.gyro_peak) || 0,
      gyro_mean: Number(features.gyro_mean) || 0,
      gyro_std: Number(features.gyro_std) || 0,
      gyro_rms: Number(features.gyro_rms) || 0,
      speed_initial: Number(features.speed_initial) || 0,
      speed_final: Number(features.speed_final) || 0,
      speed_max: Number(features.speed_max) || 0,
      speed_min: Number(features.speed_min) || 0,
      speed_drop: Number(features.speed_drop) || 0,
      speed_range: Number(features.speed_range) || 0,
    };

    try {
      const response = await api.post('/ml/accident-detection', payload, { timeout: 10000 });
      const data: AccidentDetectionResponse = response.data;
      console.log(`[AccidentDetection] Prediction: ${data.prediction.toUpperCase()} (label_id: ${data.label_id}) | Probabilities:`, data.probabilities);
      return data;
    } catch (err: any) {
      console.warn('[AccidentDetection] Inference request failed:', err?.response?.data || err.message);
      return null;
    }
  }

  /**
   * Model 2 — Severity Assessment
   * Evaluates the 19 features (17 kinematic features + impact_duration_ms + audio_detected).
   * Robust dual-tier inference: tries backend microservice first; if offline, unreachable,
   * or timed out, seamlessly executes the on-device 300-tree Random Forest classifier.
   */
  static async assessSeverity(features: VZCrashSeverityFeatures): Promise<SeverityAssessmentResponse | null> {
    if (!validateFeatureRecord(features)) {
      console.warn('[SeverityAssessment] Validation failed: invalid feature vector. Aborting inference.');
      return null;
    }

    // Clean payload to guarantee strictly the 19 finite features expected by Model 2
    const payload = {
      accel_peak: Number(features.accel_peak) || 0,
      accel_mean: Number(features.accel_mean) || 0,
      accel_std: Number(features.accel_std) || 0,
      accel_rms: Number(features.accel_rms) || 0,
      jerk_peak: Number(features.jerk_peak) || 0,
      jerk_mean: Number(features.jerk_mean) || 0,
      jerk_std: Number(features.jerk_std) || 0,
      gyro_peak: Number(features.gyro_peak) || 0,
      gyro_mean: Number(features.gyro_mean) || 0,
      gyro_std: Number(features.gyro_std) || 0,
      gyro_rms: Number(features.gyro_rms) || 0,
      speed_initial: Number(features.speed_initial) || 0,
      speed_final: Number(features.speed_final) || 0,
      speed_max: Number(features.speed_max) || 0,
      speed_min: Number(features.speed_min) || 0,
      speed_drop: Number(features.speed_drop) || 0,
      speed_range: Number(features.speed_range) || 0,
      impact_duration_ms: Number(features.impact_duration_ms) || 100,
      audio_detected: features.audio_detected ? 1 : 0,
    };

    try {
      const response = await api.post('/ml/severity', payload, { timeout: 8000 });
      const data: SeverityAssessmentResponse = response.data;
      console.log(`[SeverityAssessment] Prediction: ${data.severity.toUpperCase()} | Probabilities:`, data.probabilities);
      return data;
    } catch (err: any) {
      const errMsg = err?.response?.data?.message || err?.response?.data || err.message;
      console.warn(`[SeverityAssessment] Backend inference unavailable (${errMsg}). Seamlessly falling back to On-Device Random Forest...`);

      try {
        const rfRes = classifyCrashSeverityMl({
          a_peak: payload.accel_peak,
          delta_v: payload.speed_drop,
          jerk: payload.jerk_peak,
          gyro_peak: payload.gyro_peak,
          sound_rms: payload.audio_detected ? 0.8 : 0.1,
          duration_ms: payload.impact_duration_ms,
        });

        const top = rfRes.topClass;
        const mappedSeverity: SeverityPrediction =
          top === 'severe' ? 'Severe' : top === 'minor' ? 'Minor' : 'Moderate';

        const fallbackResult: SeverityAssessmentResponse = {
          severity: mappedSeverity,
          probabilities: {
            Minor: Number(rfRes.classProbabilities.minor?.toFixed(4)) || 0,
            Moderate: Number(rfRes.classProbabilities.moderate?.toFixed(4)) || 0,
            Severe: Number(rfRes.classProbabilities.severe?.toFixed(4)) || 0,
          },
          features: payload,
        };

        console.log(`[SeverityAssessment - On-Device RF] Prediction: ${fallbackResult.severity.toUpperCase()} (${(rfRes.confidence * 100).toFixed(1)}%) | Probabilities:`, fallbackResult.probabilities);
        return fallbackResult;
      } catch (fallbackErr: any) {
        console.error('[SeverityAssessment] On-device fallback evaluation failed:', fallbackErr?.message);
        return null;
      }
    }
  }

  /**
   * Checks ML microservice health and model loading status.
   */
  static async checkHealth(): Promise<MlHealthResponse | null> {
    try {
      const response = await api.get('/ml/health', { timeout: 5000 });
      return response.data;
    } catch (err: any) {
      console.warn('[ML] Health check failed:', err?.message);
      return null;
    }
  }
}
