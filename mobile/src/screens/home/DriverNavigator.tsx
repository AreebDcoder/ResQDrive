import { hapticMedium, hapticLight } from '../../utils/haptics';
import React, { useEffect, useState, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Platform,
  StatusBar,
  Animated,
  Dimensions,
  TouchableWithoutFeedback,
  Switch,
  Image,
  Easing,
} from 'react-native';
import { ML_CONFIG } from '../../config/mlConfig';
import { IS_DEMO_MODE, isDemoModeActive, setDemoMode } from '../../config/transientConfig';
import { ImpactFeatureExtractor } from '../../services/impactFeatureExtractor';
import { MlInferenceService, AccidentPrediction } from '../../services/mlInferenceService';
import { classifyCrashSeverityMl } from '../../services/crashSeverityMlService';
import { useSelector, useDispatch } from 'react-redux';
import { useAppDispatch } from '../../store/hooks';
import { RootState, store } from '../../store/store';
import * as Location from 'expo-location';
import { dispatchEmergencyAlert } from '../../utils/emergencyFallback';
import { getSafeDeviceLocation } from '../../utils/location';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { logoutAction } from '../../store/slices/authSlice';
import { deleteItemAsync } from '../../utils/secureStorage';
import { classifyMotionSeverity, MotionSeverity } from '../../config/motionSeverityConfig';
import { MultiModalFusionService } from '../../services/multiModalFusionService';
import { makeDirectPhoneCall } from '../../utils/directCall';
import { sensorSourceManager } from '../../services/sensorSourceManager';
import { CrashSoundDetectionService } from '../../services/crashSoundDetectionService';
import { FCMService } from '../../services/fcmService';
import { useGetVehiclesQuery } from '../../store/api/vehiclesApi';
import { useGetContactsQuery } from '../../store/api/contactsApi';
import {
  useGetPreferencesQuery,
  useUpdatePreferencesMutation,
  notificationsApi,
} from '../../store/api/notificationsApi';
import type { AppNavigation } from '../../navigation/types';
import { colors, darkColors, tints, spacing, radius, typography } from '../../theme/tokens';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import AppHeader from '../../components/AppHeader';
import IncidentsListScreen from '../IncidentsListScreen';
import DamageAssessmentScreen from '../DamageAssessmentScreen';
import HospitalsScreen from '../HospitalsScreen';
import WorkshopsScreen from '../WorkshopsScreen';
import SOSScreen from '../SOSScreen';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const DRAWER_WIDTH = Math.min(300, SCREEN_WIDTH * 0.8);
const FALLBACK_LAT = 33.6844;
const FALLBACK_LNG = 73.0479;

// ─── Live Telemetry Widget ────────────────────────────────────────────────────
const LiveTelemetryWidget = React.memo(function LiveTelemetryWidget({ drivingModeEnabled }: { drivingModeEnabled?: boolean }) {
  const { activeSource, latestReading } = useSelector((state: RootState) => state.sensor);
  return (
    <View style={styles.dashboardCard}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md }}>
        <Ionicons name="pulse-outline" size={20} color={colors.danger[500]} style={{ marginRight: spacing.sm }} />
        <Text style={styles.cardHeaderTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Live Telemetry</Text>
      </View>
      {drivingModeEnabled ? (
        <View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Source:</Text>
            <Text style={styles.telemetryValueBold} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              {activeSource === 'ble' ? 'BLE Hardware' : 'Phone Sensors'}
            </Text>
          </View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Vehicle Speed:</Text>
            <Text style={styles.telemetryValue} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              {latestReading && typeof latestReading.speedKmh === 'number'
                ? `${latestReading.speedKmh.toFixed(1)} km/h`
                : '0.0 km/h'}
            </Text>
          </View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>G-Force:</Text>
            <Text style={styles.telemetryValue} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              {latestReading ? `${latestReading.accelG.toFixed(3)} G` : '1.000 G'}
            </Text>
          </View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Rotation:</Text>
            <Text style={styles.telemetryValue} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              {latestReading ? `${latestReading.gyroDegPerSec.toFixed(1)} °/s` : '0.0 °/s'}
            </Text>
          </View>
        </View>
      ) : (
        <Text style={styles.noVehicleText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
          Telemetry inactive. Turn on Driving Mode to view live sensors.
        </Text>
      )}
    </View>
  );
});

// ─── Driver Dashboard (the Home tab content) ──────────────────────────────────
function DriverDashboard({ navigation, onOpenDrawer }: { navigation: AppNavigation; onOpenDrawer: () => void }) {
  const dispatch = useAppDispatch();
  // Batch 11: Migrated vehicles/contacts/preferences to RTK Query — auto-fetch on mount,
  // auto-refetch on tag invalidation. data is undefined initially, so default to [].
  const { data: vehiclesData } = useGetVehiclesQuery();
  const { data: contactsData } = useGetContactsQuery();
  const { data: preferences } = useGetPreferencesQuery();
  const [updatePreference] = useUpdatePreferencesMutation();
  const vehicles = vehiclesData || [];
  const contacts = contactsData || [];
  const connectionStatus = useSelector((state: RootState) => state.sensor.connectionStatus);
  const [isUpdatingPref, setIsUpdatingPref] = useState(false);

  const activeVehicle = vehicles.find((v) => v.isPrimary);
  const primaryContact = contacts.find((c) => c.priorityOrder === 1);

  const [demoModeEnabled, setDemoModeEnabled] = useState(IS_DEMO_MODE);
  const demoModeEnabledRef = useRef(demoModeEnabled);

  const handleToggleDemoMode = (val: boolean) => {
    hapticLight();
    setDemoModeEnabled(val);
    demoModeEnabledRef.current = val;
    setDemoMode(val);
  };

  const isEvaluatingModel1Ref = useRef(false);
  const lastModel1EvalTimeRef = useRef(0);

  const evaluateModel1Accident = React.useCallback(async (triggerReason: string) => {
    if (demoModeEnabledRef.current || demoModeEnabled || isDemoModeActive()) return;

    const now = Date.now();
    if (isEvaluatingModel1Ref.current || (now - lastModel1EvalTimeRef.current < 500)) {
      return;
    }

    isEvaluatingModel1Ref.current = true;
    lastModel1EvalTimeRef.current = now;

    try {
      const window = sensorSourceManager.getSensorWindow();
      if (!window?.samples || window.samples.length === 0) {
        return;
      }

      const adFeatures = ImpactFeatureExtractor.extractAccidentDetectionFeatures(window);
      const adRes = await MlInferenceService.detectAccident(adFeatures);
      if (adRes) {
        console.log(`[Model 1 (Accident Detector)] Prediction: ${adRes.prediction.toUpperCase()} (crash prob: ${(adRes.probabilities?.crash * 100 || 0).toFixed(1)}%) | Probabilities:`, adRes.probabilities);

        if (adRes.prediction === 'crash') {
          // Immediately feed values to Model 2 for severity assessment without extra wait
          const audioConf = MultiModalFusionService.getLastSoundEvent()?.confidence ?? 0.0;
          const sevFeatures = ImpactFeatureExtractor.extractSeverityFeatures(window, audioConf);
          let evaluatedSeverity: 'Severe' | 'Moderate' | 'Minor' =
            adFeatures.accel_peak >= 4.0 || audioConf >= 0.75 ? 'Severe' : 'Moderate';
          try {
            const sevRes = await MlInferenceService.assessSeverity(sevFeatures);
            if (sevRes?.severity) {
              evaluatedSeverity = sevRes.severity;
              console.log(`[Model 2 (Severity Assessor)] Pre-assessed Severity: ${evaluatedSeverity.toUpperCase()} | Probabilities:`, sevRes.probabilities);
            }
          } catch (sevErr) {
            console.warn('[Model 2 (Severity Assessor)] Error pre-assessing severity:', sevErr);
          }

          MultiModalFusionService.recordModel1CrashEvent(
            adRes.prediction,
            adRes.probabilities,
            adFeatures.accel_peak,
            adFeatures.speed_drop,
            sevFeatures,
            evaluatedSeverity
          );
        } else {
          console.log(`[Model 1 (Accident Detector)] Classified as "${adRes.prediction}". Not a vehicular crash.`);
          MultiModalFusionService.recordModel1NormalDrivingEvent(adRes.prediction);
        }
      } else {
        // Fallback: evaluate on-device Random Forest model
        const latestReading = store.getState().sensor.latestReading;
        const rfClass = latestReading?.mlClassifiedSeverity || 'none';
        const rfConf = latestReading?.mlConfidence || 0.85;
        const isCrash = rfClass === 'severe' || rfClass === 'moderate' || adFeatures.accel_peak >= 3.0;
        const pred: AccidentPrediction = isCrash ? 'crash' : 'normal_driving';
        console.log(`[Model 1 (Accident Detector - On-Device RF)] Prediction: ${pred.toUpperCase()} | ML Severity: ${rfClass.toUpperCase()} (${(rfConf * 100).toFixed(1)}%)`);
        if (isCrash) {
          const audioConf = MultiModalFusionService.getLastSoundEvent()?.confidence ?? 0.0;
          const sevFeatures = ImpactFeatureExtractor.extractSeverityFeatures(window, audioConf);
          const mappedSev: 'Severe' | 'Moderate' | 'Minor' =
            rfClass === 'severe' ? 'Severe' : rfClass === 'minor' ? 'Minor' : 'Moderate';

          MultiModalFusionService.recordModel1CrashEvent(
            'crash',
            { crash: rfConf, near_miss: 0.1, normal_driving: 0.1 },
            adFeatures.accel_peak,
            adFeatures.speed_drop,
            sevFeatures,
            mappedSev
          );
        } else {
          MultiModalFusionService.recordModel1NormalDrivingEvent(pred);
        }
      }
    } catch (err) {
      console.warn('[Model 1] Error during evaluation:', err);
    } finally {
      isEvaluatingModel1Ref.current = false;
    }
  }, [demoModeEnabled]);

  useEffect(() => {
    // Batch 11: Vehicles, contacts, and preferences are now fetched by RTK Query hooks above.
    // Only FCM device registration + listener setup remain in this effect.
    FCMService.registerDeviceWithBackend();
    const unsubscribe = FCMService.setupFCMListeners();
    return unsubscribe;
  }, []);

  useEffect(() => {
    MultiModalFusionService.subscribeToConfirmedAccidents(async (trigger) => {
      const loc = await getSafeDeviceLocation();
      const lat = loc?.latitude ?? FALLBACK_LAT;
      const lng = loc?.longitude ?? FALLBACK_LNG;

      // Extract sensor window and severity features for Model 2
      const window = sensorSourceManager.getSensorWindow();
      const peakG = trigger.motionEvent?.accelG || trigger.model1Event?.accelPeak;
      if (peakG && window?.samples && window.samples.length > 0) {
        const curMax = Math.max(...window.samples.map(s => Math.sqrt(s.ax * s.ax + s.ay * s.ay + s.az * s.az)));
        if (peakG > curMax) {
          window.samples[window.samples.length - 1].az = peakG;
        }
      }
      const audioConf = trigger.soundEvent ? trigger.soundEvent.confidence : 0.0;
      const severityFeatures =
        trigger.model1Event?.severityFeatures ||
        ImpactFeatureExtractor.extractSeverityFeatures(window, audioConf);

      let finalSeverity: 'Severe' | 'Moderate' | 'Minor' =
        trigger.model1Event?.evaluatedSeverity || trigger.combinedSeverity;

      // If severity was not already pre-assessed, evaluate with Model 2
      if (!trigger.model1Event?.evaluatedSeverity) {
        try {
          const sevRes = await MlInferenceService.assessSeverity(severityFeatures);
          if (sevRes?.severity) {
            finalSeverity = sevRes.severity;
            console.log(`[Model 2 (Severity Assessor)] Evaluated Severity: ${finalSeverity.toUpperCase()} ✅ | Probabilities:`, sevRes.probabilities);
          }
        } catch (sevErr) {
          console.warn('[Model 2 VZCrash] Severity assessment offline, using on-device RF:', sevErr);
          const rfRes = classifyCrashSeverityMl({
            a_peak: severityFeatures.accel_peak,
            delta_v: severityFeatures.speed_drop,
            jerk: severityFeatures.jerk_peak,
            gyro_peak: severityFeatures.gyro_peak,
            sound_rms: audioConf,
            duration_ms: severityFeatures.impact_duration_ms,
          });
          finalSeverity = rfRes.topClass === 'severe' ? 'Severe' : rfRes.topClass === 'minor' ? 'Minor' : 'Moderate';
          console.log(`[Model 2 (Severity Assessor - On-Device RF)] Evaluated Severity: ${finalSeverity.toUpperCase()} ✅ (${(rfRes.confidence * 100).toFixed(1)}%) | Probabilities:`, rfRes.classProbabilities);
        }
      } else {
        console.log(`[Model 2 (Severity Assessor)] Pre-assessed Severity Ready: ${finalSeverity.toUpperCase()} ✅ (Zero dispatch delay)`);
      }

      const countdownSeconds = finalSeverity === 'Severe' ? 10 : 20;
      console.log(`[Model 2 (Severity Assessor)] Launch Countdown Screen (${countdownSeconds}s for ${finalSeverity})`);

      navigation.navigate('Countdown', {
        latitude: lat,
        longitude: lng,
        severity: finalSeverity,
        countdownSeconds,
        severityFeatures,
      });
    });

    CrashSoundDetectionService.subscribeToCrashEvents((confidence, topClass) => {
      MultiModalFusionService.recordSoundEvent(confidence, topClass);
      if (!demoModeEnabledRef.current && !demoModeEnabled && !isDemoModeActive()) {
        evaluateModel1Accident('Crash Sound Detected (YAMNet)');
      }
    });

    const isMonitoringActive = Boolean(preferences?.drivingModeEnabled || demoModeEnabled);

    if (isMonitoringActive) {
      CrashSoundDetectionService.startMonitoring();
    } else {
      CrashSoundDetectionService.stopMonitoring();
    }
    return () => { CrashSoundDetectionService.stopMonitoring(); };
  }, [preferences?.drivingModeEnabled, demoModeEnabled, evaluateModel1Accident]);

  useEffect(() => {
    const isMonitoringActive = Boolean(preferences?.drivingModeEnabled || demoModeEnabled);
    let unsubscribeSensors: (() => void) | null = null;
    let lastDemoMotionTime = 0;

    if (isMonitoringActive) {
      unsubscribeSensors = sensorSourceManager.onSensorEvent((reading) => {
        const severity = reading.motionSeverity || classifyMotionSeverity(reading.accelG, reading.gyroDegPerSec);
        const now = Date.now();

        if (demoModeEnabledRef.current || demoModeEnabled || isDemoModeActive()) {
          // ════════ DEMO MODE (INDOOR PRESENTATION) ════════
          const isDemoShake =
            severity === 'severe' ||
            severity === 'moderate' ||
            reading.accelG >= 1.25 ||
            (reading.accelG >= 1.15 && reading.gyroDegPerSec >= 80);

          if (isDemoShake) {
            const demoShakeSeverity: MotionSeverity =
              reading.accelG >= 4.0
                ? 'severe'
                : reading.accelG >= 3.0
                  ? 'moderate'
                  : 'minor';

            MultiModalFusionService.recordMotionEvent(
              demoShakeSeverity,
              reading.accelG,
              reading.gyroDegPerSec,
              reading.mlClassifiedSeverity,
              reading.mlConfidence
            );
          }
        } else {
          // ════════ REAL DRIVING MODE (ON THE ROAD) ════════
          // Scenario B: Kinetic impact spike triggers Model 1 (17 features)
          // Scenario A: Sound waiting triggers Model 1 to evaluate telemetry buffer
          const isImpactMotion = severity === 'severe' || severity === 'moderate' || reading.accelG >= 1.5;
          const isSoundWaiting = MultiModalFusionService.isSoundWindowActive();

          if (isImpactMotion || isSoundWaiting) {
            evaluateModel1Accident(
              isImpactMotion
                ? 'Kinetic Telemetry Impact Spike'
                : 'Model 1 evaluates telemetry buffer (Sound Waiting)'
            );
          }
        }
      });
      sensorSourceManager.start();
    } else {
      sensorSourceManager.stop();
    }
    return () => {
      if (unsubscribeSensors) unsubscribeSensors();
      sensorSourceManager.stop();
    };
  }, [preferences?.drivingModeEnabled, demoModeEnabled, evaluateModel1Accident]);

  const handleQuickCall = () => {
  hapticLight();
    if (primaryContact) makeDirectPhoneCall(primaryContact.phoneNumber);
  };

  const handleToggleDrivingMode = async () => {
  hapticMedium();
    if (!preferences) return;
    const key = 'drivingModeEnabled';
    const currentValue = preferences.drivingModeEnabled;
    const newValue = !currentValue;
    // Batch 11: Optimistic UI update via RTK Query cache patch (replaces slice dispatch).
    const patchAction = dispatch(
      notificationsApi.util.updateQueryData('getPreferences', undefined, (draft: any) => {
        if (draft) {
          draft[key] = newValue;
        }
      })
    );
    setIsUpdatingPref(true);
    try {
      // Batch 11: RTK Query mutation — invalidates 'Preferences' tag + auto-refetch.
      await updatePreference({ [key]: newValue }).unwrap();
    } catch (err) {
      // Revert on failure.
      patchAction.undo();
    } finally {
      setIsUpdatingPref(false);
    }
  };

  const insets = useSafeAreaInsets();

  return (
    <View style={styles.screenWrapper}>
      {/* Unified Top Header */}
      <AppHeader
        title={
          <Text style={styles.topBarTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            ResQ<Text style={{ color: colors.danger[500] }}>Drive</Text>
          </Text>
        }
        subtitle="Driver Safety & Telemetry"
        navigation={navigation}
        isInline={true}
        onOpenDrawer={onOpenDrawer}
      />

      <ScrollView
        style={styles.scrollContainer}
        contentContainerStyle={{ paddingTop: spacing.md, paddingBottom: spacing['4xl'] }}
        showsVerticalScrollIndicator={false}
      >
        {/* FYP Evaluation / Demo Mode Toggle Card */}
        <View
          style={[
            styles.dashboardCard,
            {
              borderLeftWidth: 4,
              borderLeftColor: demoModeEnabled ? colors.danger[500] : colors.success[500],
              backgroundColor: demoModeEnabled ? 'rgba(229, 57, 53, 0.10)' : 'rgba(0, 230, 118, 0.08)',
              borderColor: demoModeEnabled ? 'rgba(229, 57, 53, 0.3)' : 'rgba(0, 230, 118, 0.2)',
              marginBottom: spacing.md,
            },
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: spacing.sm }}>
              <Ionicons
                name={demoModeEnabled ? 'flask' : 'shield-checkmark'}
                size={24}
                color={demoModeEnabled ? colors.danger[500] : colors.success[500]}
                style={{ marginRight: spacing.sm }}
              />
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: '700',
                    color: demoModeEnabled ? colors.danger[500] : colors.success[500],
                  }}
                >
                  {demoModeEnabled ? 'FYP Evaluation / Demo Mode' : 'Real-World Road Mode'}
                </Text>
                <Text style={{ fontSize: 11, color: darkColors.textSecondary, marginTop: 2 }}>
                  {demoModeEnabled
                    ? 'Active: Shaking phone & playing crash sound triggers demo countdown'
                    : 'Active: Production safety with strict false-alarm filtering on roads'}
                </Text>
              </View>
            </View>
            <Switch
              value={demoModeEnabled}
              onValueChange={handleToggleDemoMode}
              trackColor={{ false: '#2C2C3E', true: 'rgba(229, 57, 53, 0.45)' }}
              thumbColor={demoModeEnabled ? colors.danger[500] : '#A0A0B8'}
            />
          </View>
        </View>

        {/* Paired Vehicle Widget */}
        <View style={styles.dashboardCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md }}>
            <Ionicons name="car-outline" size={20} color={colors.danger[500]} style={{ marginRight: spacing.sm }} />
            <Text style={styles.cardHeaderTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              Paired Vehicle
            </Text>
          </View>
          {activeVehicle ? (
            <View style={styles.vehicleDetailsBlock}>
              <Text style={styles.activeVehicleName} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                {activeVehicle.make} {activeVehicle.model} ({activeVehicle.year})
              </Text>
              <View style={styles.activePlateBadge}>
                <Text style={styles.activePlateText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  {activeVehicle.licensePlate.toUpperCase()}
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.vehicleDetailsBlock}>
              <Text style={styles.noVehicleText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                No active vehicle paired for crash detection.
              </Text>
              <TouchableOpacity
                style={styles.actionBtnSecondary}
                onPress={() => navigation.navigate('MyVehicles')}
                accessibilityRole="button"
              >
                <Ionicons name="add" size={16} color={darkColors.text} style={{ marginRight: spacing.xs }} />
                <Text style={styles.actionBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  Add Vehicle
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* Emergency Contact Quick Access */}
        <View style={styles.dashboardCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md }}>
            <Ionicons name="call-outline" size={20} color={colors.danger[500]} style={{ marginRight: spacing.sm }} />
            <Text style={styles.cardHeaderTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              Quick-Access Contact
            </Text>
          </View>
          {primaryContact ? (
            <View style={styles.contactDetailsBlock}>
              <View style={{ flex: 1, marginRight: spacing.md }}>
                <Text style={styles.contactDisplayName} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  {primaryContact.name}
                </Text>
                <Text style={styles.contactDisplaySub} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  {primaryContact.relationship} • {primaryContact.phoneNumber}
                </Text>
              </View>
              <TouchableOpacity style={styles.callNowBtn} onPress={handleQuickCall} accessibilityRole="button">
                <Ionicons name="call" size={15} color="#FFFFFF" style={{ marginRight: spacing.xs }} />
                <Text style={styles.callNowBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  CALL
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.vehicleDetailsBlock}>
              <Text style={styles.noVehicleText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                No emergency contacts registered.
              </Text>
              <TouchableOpacity
                style={styles.actionBtnSecondary}
                onPress={() => navigation.navigate('EmergencyContacts')}
                accessibilityRole="button"
              >
                <Ionicons name="add" size={16} color={darkColors.text} style={{ marginRight: spacing.xs }} />
                <Text style={styles.actionBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  Add Contact
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* Live Telemetry */}
        <LiveTelemetryWidget drivingModeEnabled={preferences?.drivingModeEnabled || demoModeEnabled} />

        {/* Driving Mode Toggle (Enlarged Vehicle Ignition Button) */}
        <View style={[styles.dashboardCard, { alignItems: 'center', paddingVertical: spacing.xl }]}>
          <TouchableOpacity
            onPress={handleToggleDrivingMode}
            disabled={isUpdatingPref || !preferences}
            style={[
              styles.drivingModeCircle,
              preferences?.drivingModeEnabled ? styles.circleActive : styles.circleInactive,
            ]}
            activeOpacity={0.8}
            accessibilityRole="button"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Ionicons
              name="power"
              size={68}
              color={preferences?.drivingModeEnabled ? '#FFFFFF' : colors.danger[500]}
            />
          </TouchableOpacity>
          <Text style={styles.drivingModeStatusText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            Driving Mode
          </Text>
          <View
            style={[
              styles.drivingModeStatusPill,
              {
                backgroundColor: preferences?.drivingModeEnabled
                  ? 'rgba(0, 230, 118, 0.15)'
                  : 'rgba(229, 57, 53, 0.15)',
              },
            ]}
          >
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: preferences?.drivingModeEnabled
                    ? colors.success[500]
                    : colors.danger[500],
                },
              ]}
            />
            <Text
              style={[
                styles.drivingModeActionText,
                {
                  color: preferences?.drivingModeEnabled
                    ? colors.success[400]
                    : colors.danger[400],
                },
              ]}
              allowFontScaling={true}
              maxFontSizeMultiplier={1.5}
            >
              {preferences?.drivingModeEnabled
                ? 'ACTIVE • SENSORS MONITORING'
                : 'OFF • TAP TO START'}
            </Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

// ─── Native Slide-in Drawer ───────────────────────────────────────────────────
function SlideDrawer({
  isOpen,
  onClose,
  navigation,
}: {
  isOpen: boolean;
  onClose: () => void;
  navigation: AppNavigation;
}) {
  const dispatch = useDispatch();
  const user = useSelector((state: RootState) => state.auth.user);
  const [visible, setVisible] = useState(isOpen);
  const animX = useRef(new Animated.Value(-DRAWER_WIDTH)).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isOpen) {
      setVisible(true);
      Animated.parallel([
        Animated.timing(animX, {
          toValue: 0,
          duration: 280,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 280,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(animX, {
          toValue: -DRAWER_WIDTH,
          duration: 240,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: 240,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) {
          setVisible(false);
        }
      });
    }
  }, [isOpen]);

  if (!visible) return null;

  const drawerItems = [
    { label: 'My Profile', icon: 'person-outline', route: 'Profile' },
    { label: 'My Vehicles', icon: 'car-outline', route: 'MyVehicles' },
    { label: 'Emergency Contacts', icon: 'people-outline', route: 'EmergencyContacts' },
    { label: 'Emergency Alert', icon: 'warning-outline', route: 'EmergencyNotification' },
    { label: 'Send SOS', icon: 'alert-circle-outline', route: 'SOS' },
    { label: 'Notification History', icon: 'notifications-outline', route: 'NotificationHistory' },
    { label: 'Preferences', icon: 'settings-outline', route: 'NotificationPreferences' },
  ];

  const handleNav = (route: string) => {
    onClose();
    (navigation as any).navigate(route);
  };

  const handleLogout = async () => {
    onClose();
    await deleteItemAsync('accessToken');
    await deleteItemAsync('refreshToken');
    await deleteItemAsync('userProfile');
    dispatch(logoutAction());
  };

  return (
    <View style={StyleSheet.absoluteFillObject} pointerEvents="box-none">
      {/* Dimmed Backdrop */}
      <TouchableWithoutFeedback onPress={onClose}>
        <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]} />
      </TouchableWithoutFeedback>

      {/* Slide-in Panel */}
      <Animated.View style={[styles.drawerPanel, { transform: [{ translateX: animX }] }]}>
        {/* User Header */}
        <View style={styles.drawerHeader}>
          <View style={styles.drawerAvatar}>
            {(user?.profilePictureUrl || (user as any)?.profilePicture || (user as any)?.avatarUrl || (user as any)?.avatar) ? (
              <Image
                source={{ uri: (user?.profilePictureUrl || (user as any)?.profilePicture || (user as any)?.avatarUrl || (user as any)?.avatar) }}
                style={styles.drawerAvatarImage}
                resizeMode="cover"
              />
            ) : user?.fullName ? (
              <Text style={styles.drawerAvatarInitials}>
                {user.fullName.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()}
              </Text>
            ) : (
              <Ionicons name="person" size={24} color={colors.danger[500]} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.drawerUserName} allowFontScaling={true} maxFontSizeMultiplier={1.5} numberOfLines={1}>
              {user?.fullName || 'Driver'}
            </Text>
            <Text style={styles.drawerUserRole} allowFontScaling={true} maxFontSizeMultiplier={1.5} numberOfLines={1}>
              {user?.phoneNumber || ''}
            </Text>
          </View>
          <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
            <Ionicons name="close" size={22} color={darkColors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Menu Items */}
        <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
          {drawerItems.map((item, index) => (
            <TouchableOpacity
              key={index}
              style={styles.drawerItem}
              onPress={() => handleNav(item.route)}
              accessibilityRole="button"
              accessibilityLabel={item.label}
            >
              <Ionicons name={item.icon as any} size={22} color={darkColors.textSecondary} style={{ marginRight: spacing.md }} />
              <Text style={styles.drawerItemText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{item.label}</Text>
              <Ionicons name="chevron-forward" size={18} color={darkColors.textTertiary} />
            </TouchableOpacity>
          ))}

          {/* Dev Tools */}
          {__DEV__ && (
            <>
              <View style={styles.drawerDivider} />
              <Text style={styles.drawerSectionLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>DEV TOOLS</Text>
              <TouchableOpacity style={styles.drawerItem} onPress={() => handleNav('BleSensorDemo')} accessibilityRole="button">
                <Ionicons name="bluetooth-outline" size={22} color={colors.warning[500]} style={{ marginRight: spacing.md }} />
                <Text style={styles.drawerItemText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>BLE Diagnostics</Text>
              </TouchableOpacity>
            </>
          )}
        </ScrollView>

        {/* Logout */}
        <View style={styles.drawerFooter}>
          <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout} accessibilityRole="button" accessibilityLabel="Logout">
            <Ionicons name="log-out-outline" size={22} color={colors.danger[500]} style={{ marginRight: spacing.md }} />
            <Text style={styles.logoutBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Log Out</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
}

// ─── Bottom Tab Navigator ─────────────────────────────────────────────────────
const Tab = createBottomTabNavigator();

export default function DriverNavigator({ navigation }: { navigation: AppNavigation }) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleOpenDrawer = React.useCallback(() => {
    setDrawerOpen(true);
  }, []);

  const renderDriverDashboard = React.useCallback(
    () => <DriverDashboard navigation={navigation} onOpenDrawer={handleOpenDrawer} />,
    [navigation, handleOpenDrawer]
  );

  return (
    <View style={{ flex: 1 }}>
      <Tab.Navigator
        screenOptions={{
          headerShown: false,
          tabBarStyle: {
            backgroundColor: darkColors.surface,
            borderTopColor: darkColors.border,
            borderTopWidth: 1,
            paddingBottom: 4,
            height: 60,
          },
          tabBarActiveTintColor: colors.danger[500],
          tabBarInactiveTintColor: darkColors.textTertiary,
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        }}
      >
        <Tab.Screen
          name="HomeTab"
          options={{
            tabBarIcon: ({ color, size }: { color: string; size: number }) => <Ionicons name="home" size={size} color={color} />,
            tabBarLabel: 'Home',
          }}
        >
          {renderDriverDashboard}
        </Tab.Screen>
        <Tab.Screen
          name="AlertsTab"
          options={{
            tabBarIcon: ({ color, size }: { color: string; size: number }) => <Ionicons name="warning" size={size} color={color} />,
            tabBarLabel: 'Alerts',
          }}
        >
          {() => <IncidentsListScreen navigation={navigation} isInline={true} />}
        </Tab.Screen>
        <Tab.Screen
          name="DamageTab"
          options={{
            tabBarIcon: ({ color, size }: { color: string; size: number }) => <Ionicons name="construct" size={size} color={color} />,
            tabBarLabel: 'Damage',
          }}
        >
          {() => <DamageAssessmentScreen navigation={navigation} isInline={true} />}
        </Tab.Screen>
        <Tab.Screen
          name="HospitalsTab"
          options={{
            tabBarIcon: ({ color, size }: { color: string; size: number }) => (
              <MaterialCommunityIcons name="hospital-building" size={size + 2} color={color} />
            ),
            tabBarLabel: 'Hospitals',
          }}
        >
          {() => <HospitalsScreen navigation={navigation} isInline={true} />}
        </Tab.Screen>
        <Tab.Screen
          name="WorkshopsTab"
          options={{
            tabBarIcon: ({ color, size }: { color: string; size: number }) => <Ionicons name="build" size={size} color={color} />,
            tabBarLabel: 'Workshops',
          }}
        >
          {() => <WorkshopsScreen navigation={navigation} isInline={true} />}
        </Tab.Screen>
      </Tab.Navigator>

      {/* Native Slide Drawer Overlay */}
      <SlideDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        navigation={navigation}
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  screenWrapper: { flex: 1, backgroundColor: darkColors.background },
  scrollContainer: { flex: 1, backgroundColor: darkColors.background },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
    backgroundColor: darkColors.surface,
    borderBottomWidth: 1,
    borderBottomColor: darkColors.border,
  },
  menuBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: tints.glassCard,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  bleHeaderBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: tints.glassCard,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    position: 'relative',
  },
  bleHeaderDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    position: 'absolute',
    top: 6,
    right: 6,
  },
  topBarTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: darkColors.text,
    letterSpacing: 0.5,
  },
  dashboardCard: {
    backgroundColor: tints.glassCard,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
    marginHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  cardHeaderTitle: { fontSize: typography.fontSize.md, fontWeight: typography.fontWeight.bold, color: darkColors.text },
  vehicleDetailsBlock: { flexDirection: 'column', gap: spacing.sm },
  activeVehicleName: { fontSize: typography.fontSize.lg, fontWeight: typography.fontWeight.semibold, color: darkColors.text },
  activePlateBadge: { backgroundColor: colors.danger[500], paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.sm, alignSelf: 'flex-start', marginTop: spacing.xs },
  activePlateText: { color: darkColors.text, fontSize: typography.fontSize.sm, fontWeight: typography.fontWeight.bold, letterSpacing: 1 },
  noVehicleText: { fontSize: typography.fontSize.sm, color: darkColors.textSecondary, marginBottom: spacing.sm },
  actionBtnSecondary: { flexDirection: 'row', alignItems: 'center', backgroundColor: tints.whiteSubtle, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, alignSelf: 'flex-start' },
  actionBtnText: { color: darkColors.text, fontSize: typography.fontSize.sm, fontWeight: typography.fontWeight.medium },
  contactDetailsBlock: { flexDirection: 'row', alignItems: 'center' },
  contactDisplayName: { fontSize: typography.fontSize.lg, fontWeight: typography.fontWeight.semibold, color: darkColors.text },
  contactDisplaySub: { fontSize: typography.fontSize.xs, color: darkColors.textSecondary, marginTop: 2 },
  callNowBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.danger[500],
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 3,
  },
  callNowBtnText: { color: '#FFFFFF', fontSize: typography.fontSize.xs, fontWeight: typography.fontWeight.bold, letterSpacing: 0.5 },
  telemetryRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: spacing.xs },
  telemetryLabel: { fontSize: typography.fontSize.sm, color: darkColors.textSecondary },
  telemetryValueBold: { fontSize: typography.fontSize.sm, fontWeight: typography.fontWeight.bold, color: darkColors.text },
  telemetryValue: { fontSize: typography.fontSize.sm, color: darkColors.text },
  drivingModeCircle: {
    width: 136,
    height: 136,
    borderRadius: 68,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  circleActive: {
    backgroundColor: colors.danger[500],
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 8,
    borderWidth: 4,
    borderColor: 'rgba(255, 255, 255, 0.3)',
  },
  circleInactive: {
    backgroundColor: tints.whiteSubtle,
    borderWidth: 3,
    borderColor: colors.danger[700],
  },
  drivingModeStatusText: { fontSize: typography.fontSize.lg, fontWeight: typography.fontWeight.bold, color: darkColors.text, marginBottom: 2 },
  drivingModeActionText: { fontSize: typography.fontSize.xs, fontWeight: typography.fontWeight.semibold },
  drivingModeStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    marginTop: 4,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 6,
  },
  bleBadgeRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs },
  bleBadgeText: { fontSize: typography.fontSize.xs, color: darkColors.textTertiary },
  // Native Drawer styles
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    zIndex: 998,
  },
  drawerPanel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: DRAWER_WIDTH,
    backgroundColor: darkColors.surface,
    zIndex: 999,
    elevation: 16,
    shadowColor: '#000',
    shadowOffset: { width: 4, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 12,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 16 : 48,
    paddingBottom: spacing.lg,
    backgroundColor: tints.glassCard,
    borderBottomWidth: 1,
    borderBottomColor: darkColors.border,
  },
  drawerAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: tints.dangerSubtle,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: 'rgba(229, 57, 53, 0.35)',
  },
  drawerAvatarImage: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  drawerAvatarInitials: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.danger[500],
  },
  drawerUserName: { fontSize: typography.fontSize.lg, fontWeight: typography.fontWeight.bold, color: darkColors.text },
  drawerUserRole: { fontSize: typography.fontSize.xs, color: darkColors.textSecondary, marginTop: 2 },
  drawerItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md, paddingHorizontal: spacing.lg },
  drawerItemText: { flex: 1, fontSize: typography.fontSize.md, color: darkColors.text, fontWeight: typography.fontWeight.medium },
  drawerDivider: { height: 1, backgroundColor: darkColors.border, marginVertical: spacing.sm, marginHorizontal: spacing.lg },
  drawerSectionLabel: { fontSize: typography.fontSize.xs, fontWeight: typography.fontWeight.bold, color: darkColors.textTertiary, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, letterSpacing: 1 },
  drawerFooter: { borderTopWidth: 1, borderTopColor: darkColors.border, padding: spacing.lg, paddingBottom: Platform.OS === 'android' ? 24 : 36 },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm },
  logoutBtnText: { fontSize: typography.fontSize.md, color: colors.danger[500], fontWeight: typography.fontWeight.semibold },
});