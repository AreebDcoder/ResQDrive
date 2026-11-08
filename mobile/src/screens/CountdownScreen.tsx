import { hapticLight, hapticSuccess } from '../utils/haptics';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  AccessibilityInfo,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  Vibration,
  BackHandler,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSelector, useDispatch } from 'react-redux';
import { RootState } from '../store/store';
import { fetchContactsSuccess } from '../store/slices/contactsSlice';
import { useCreateIncidentMutation } from '../store/api/incidentsApi';
import {
  useTriggerEmergencyMutation,
  useDispatchAlertMutation,
} from '../store/api/emergencyApi';
import api from '../api/axios';
import * as Notifications from 'expo-notifications';
import { dispatchEmergencyAlert } from '../utils/emergencyFallback';
import * as Sms from 'expo-sms';
import * as Location from 'expo-location';
import { getAddressFromCoords } from '../utils/location';
import { VoiceCommandService } from '../services/voiceCommandService';
import { CrashSoundDetectionService } from '../services/crashSoundDetectionService';
import { sendBulkBackgroundSMS } from '../utils/directSms';
import { MultiModalFusionService } from '../services/multiModalFusionService';
import { MlInferenceService } from '../services/mlInferenceService';
import { colors, darkColors, tints } from '../theme/tokens';
import { Ionicons } from '@expo/vector-icons';
import { makeDirectPhoneCall } from '../utils/directCall';

const COUNTDOWN_SECONDS = 10;

export default function CountdownScreen({ navigation, route }: any) {
  const dispatch = useDispatch();
  const { latitude, longitude, severity: initialSeverity = 'Moderate', countdownSeconds, severityFeatures } = route.params || {};
  const [severity, setSeverity] = useState<string>(initialSeverity);
  const initialCountdown = countdownSeconds || (initialSeverity === 'Severe' ? 10 : 20);
  const contacts = useSelector((state: RootState) => state.contacts.list);
  const user = useSelector((state: RootState) => state.auth.user);

  // Batch 11: Migrated emergency-dispatch mutations to RTK Query.
  // These are component-level hooks invoked inside handleTimeout (async callback).
  // Note: the api.get('/emergency-contacts') one-off fetch in handleTimeout
  // is intentionally kept as `api.get` — RTK Query hooks can't be called
  // conditionally inside callbacks, and we need the LATEST contacts before dispatch.
  const [createIncident] = useCreateIncidentMutation();
  const [triggerEmergency] = useTriggerEmergencyMutation();
  const [dispatchAlert] = useDispatchAlertMutation();

  const [secondsLeft, setSecondsLeft] = useState(initialCountdown);
  const [isDispatching, setIsDispatching] = useState(false);
  const [isCancelled, setIsCancelled] = useState(false);
  const [dispatchComplete, setDispatchComplete] = useState(false);
  const [isDevMode, setIsDevMode] = useState(false);
  const [backendChannels, setBackendChannels] = useState<any>(null);
  const [dispatchStatus, setDispatchStatus] = useState<{
    backend: 'pending' | 'sending' | 'sent' | 'failed';
    sms: 'pending' | 'sending' | 'sent' | 'sent-via-device' | 'failed';
    push: 'pending' | 'sent' | 'failed';
    email: 'pending' | 'sent' | 'failed';
    whatsapp: 'pending' | 'sent' | 'failed';
    module68: 'pending' | 'triggered' | 'failed';
    incident: 'pending' | 'logged' | 'failed';
  }>({
    backend: 'pending', sms: 'pending', push: 'pending',
    email: 'pending', whatsapp: 'pending', module68: 'pending', incident: 'pending',
  });
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // CRITICAL FIX: Guard ref to prevent duplicate emergency dispatch.
  // When handleTimeout runs, it updates Redux state (contacts), which
  // causes handleTimeout to be recreated, which causes the interval
  // useEffect to re-run, which creates a new interval that immediately
  // fires handleTimeout again — infinite loop of SMS/WhatsApp/Email.
  const hasDispatchedRef = useRef(false);

  // Batch 7 Phase 4: Respect Reduce Motion accessibility setting
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    // Skip decorative entrance fade-in when Reduce Motion is enabled
    if (reduceMotion) {
      fadeAnim.setValue(1);
      return;
    }
    Animated.timing(fadeAnim, { toValue: 1, duration: 400, useNativeDriver: true }).start();
  }, [fadeAnim, reduceMotion]);

  // Refresh emergency contacts list from backend on mount to guarantee fresh priority order
  useEffect(() => {
    const syncContacts = async () => {
      try {
        const res = await api.get('/emergency-contacts');
        if (res.data && Array.isArray(res.data) && res.data.length > 0) {
          dispatch(fetchContactsSuccess(res.data));
        }
      } catch (err) {
      }
    };
    syncContacts();
  }, [dispatch]);

  // Prevent Android back button from silently escaping the countdown
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => backHandler.remove();
  }, []);

  // Pulse animation for the big number
  useEffect(() => {
    Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.15, duration: 400, useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1, duration: 400, useNativeDriver: true }),
    ]).start();
    Vibration.vibrate(100);
  }, [secondsLeft]);

  const logIncident = useCallback(
    async (status: 'FALSE_ALARM' | 'ACTIVE', dispatchStatus?: Record<string, any>) => {
      try {
        // Batch 11: RTK Query mutation — invalidates 'IncidentList' tag.
        // Cast to any: incidentsApi Incident type doesn't include alertDispatchStatus,
        // but the backend accepts it (it's part of the DB schema).
        const result = await createIncident({
          type: 'AUTO',
          severity: status === 'FALSE_ALARM' ? 'NONE' : severity.toUpperCase(),
          status,
          occurredAt: new Date().toISOString(),
          latitude,
          longitude,
          description:
            status === 'FALSE_ALARM'
              ? 'Countdown cancelled by user false alarm'
              : 'Countdown reached zero emergency alert dispatched',
          alertDispatchStatus: dispatchStatus,
        } as any).unwrap();
        return result;
      } catch (err) {
        return null;
      }
    },
    [severity, latitude, longitude, createIncident],
  );

const handleCancel = useCallback(
  async (method: 'BUTTON' | 'VOICE' = 'BUTTON') => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    VoiceCommandService.stopListening();
    setIsCancelled(true);
    MultiModalFusionService.reset();
    await logIncident('FALSE_ALARM');
    setTimeout(() => {
      if (navigation.canGoBack()) {
        navigation.goBack();
      } else {
        navigation.navigate('Home'); // Or your main tab/dashboard screen route name
      }
    }, 1200);
  },
  [logIncident, navigation],
);

  const handleTimeout = useCallback(async () => {
    // CRITICAL FIX: Guard against duplicate dispatch.
    if (hasDispatchedRef.current) return;
    hasDispatchedRef.current = true;

    if (intervalRef.current) clearInterval(intervalRef.current);
    VoiceCommandService.stopListening();
    setIsDispatching(true);

    // 0. Ensure contacts are strictly ordered by priority (Priority 1 first, Priority 2 second...)
    let currentContacts = contacts || [];
    try {
      const freshRes = await api.get('/emergency-contacts');
      if (freshRes.data && Array.isArray(freshRes.data) && freshRes.data.length > 0) {
        currentContacts = freshRes.data;
        dispatch(fetchContactsSuccess(freshRes.data));
      }
    } catch (e) {
    }

    const sortedContacts = [...currentContacts].sort(
      (a: any, b: any) => (a.priorityOrder ?? 999) - (b.priorityOrder ?? 999)
    );

    const dispatchContacts = sortedContacts
      .map((c: any) => ({
        name: c.name || 'Emergency Contact',
        phoneNumber: c.phoneNumber,
        email: c.email || undefined,
        priorityOrder: c.priorityOrder ?? 1,
      }))
      .filter((c: any) => Boolean(c.phoneNumber));

    // 0. Ensure high-accuracy current GPS location before dispatch
    let realLat = latitude;
    let realLng = longitude;
    let resolvedAddress: string | undefined;
    try {
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      if (pos?.coords?.latitude && pos?.coords?.longitude) {
        realLat = pos.coords.latitude;
        realLng = pos.coords.longitude;
      }
    } catch (locErr) {
    }

    const mapsLink = `https://www.google.com/maps?q=${realLat},${realLng}`;

    setDispatchStatus({
      backend: 'sending', sms: 'pending', push: 'pending',
      email: 'pending', whatsapp: 'pending', module68: 'pending', incident: 'pending',
    });

    // ═══ STEP 0: Evaluate confirmed accident severity with Model 2 (Random Forest) ═══
    let evaluatedSeverity = severity;
    if (severityFeatures) {
      try {
        console.log('[Countdown] Evaluating confirmed accident severity with Model 2 (Random Forest)...');
        const sevRes = await MlInferenceService.assessSeverity(severityFeatures);
        if (sevRes?.severity) {
          evaluatedSeverity = sevRes.severity;
          setSeverity(evaluatedSeverity);
          console.log(`[Countdown] Severity Model 2 Result: ${evaluatedSeverity.toUpperCase()} | Probabilities:`, sevRes.probabilities);
        }
      } catch (sevErr) {
        console.warn('[Countdown] Severity Model 2 evaluation error:', sevErr);
      }
    }

// ═══ STEP 1: Log incident in database ═══
    let incident = null;

    // Reverse geocode address from coordinates
    let address: string | undefined;
    try {
      const nativeAddr = await getAddressFromCoords(realLat, realLng);
      if (nativeAddr && nativeAddr.trim().length > 3) {
        address = nativeAddr.trim();
      } else {
      const geoRes = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${realLat}&lon=${realLng}&accept-language=en`,
        { headers: { 'User-Agent': 'ResQDrive/1.0' } }
      );
        const geoData = await geoRes.json();
        if (geoData?.address) {
          const addr = geoData.address;
          const parts = [
            addr.road || addr.amenity || addr.street,
            addr.suburb || addr.neighbourhood || addr.city_district || addr.residential,
            addr.city || addr.town || addr.state,
          ].filter(Boolean);
          address = parts.join(', ');
        } else if (geoData?.display_name) {
          address = geoData.display_name
            .split(',')
            .map((s: string) => s.trim())
            .filter((s: string) => s.length > 0 && !/^\d{4,6}$/.test(s) && !/^[A-Z0-9]{2,8}\+[A-Z0-9]{2,8}/i.test(s))
            .slice(0, 3)
            .join(', ');
        }
      }
    } catch (err) {
    }

    try {
      // Batch 11: RTK Query mutation. Auto-invalidates 'IncidentList' tag.
      const result = await createIncident({
        type: 'AUTO',
        severity: evaluatedSeverity.toUpperCase(),
        status: 'ACTIVE',
        occurredAt: new Date().toISOString(),
        latitude: realLat,
        longitude: realLng,
        address, // ← NEW: stores real street/city name in database
        description: `Countdown reached zero — emergency alert dispatched (${evaluatedSeverity})`,
      }).unwrap();
      incident = result;
      setDispatchStatus(prev => ({ ...prev, incident: 'logged' }));
    } catch (err) {
      setDispatchStatus(prev => ({ ...prev, incident: 'failed' }));
    }

    // ═══ STEP 2: Trigger Module 6.8 (RoboCall voice call + RoboSMS) ═══
    let acknowledgeUrl: string | undefined;
    let emergencyNotificationResult: any = null;
    let backendReachable = false;
    let roboCallSucceeded = false;   // did RoboCall actually place a call to priority 1?
    let roboSmsSucceeded = false;    // did RoboSMS actually send an SMS to priority 1?
    try {
      // Batch 11: RTK Query mutation. Invalidates 'Emergency' tag.
      const response = await triggerEmergency({
        incidentId: incident?.id,
        severity: evaluatedSeverity,
        message: `Accident detected (${evaluatedSeverity})`,
        latitude: realLat,
        longitude: realLng,
        address: address || incident?.address,
      }).unwrap();
      emergencyNotificationResult = response;
      acknowledgeUrl = response?.acknowledgeUrl;
      backendReachable = true;
      // CRITICAL: Read the actual RoboCall/RoboSMS success flags from the backend response.
      // These are the SOLE signals used to decide whether to fire SIM call/SMS fallback.
      //   roboCallSucceeded=true  → RoboCall placed, skip SIM call to primary
      //   roboCallSucceeded=false → RoboCall failed/missing creds, call primary from SIM
      //   roboSmsSucceeded=true   → RoboSMS sent, skip SIM SMS
      //   roboSmsSucceeded=false  → RoboSMS failed/missing creds, send SIM SMS
      roboCallSucceeded = response?.roboCallSucceeded === true;
      roboSmsSucceeded = response?.roboSmsSucceeded === true;
      console.log(`[Countdown] STEP 2: backendReachable=true, roboCallSucceeded=${roboCallSucceeded}, roboSmsSucceeded=${roboSmsSucceeded}`);
      setDispatchStatus(prev => ({ ...prev, module68: 'triggered' }));
    } catch (err: any) {
      // Network error / timeout / 4xx / 5xx — backend completely unreachable.
      // Both RoboCall and RoboSMS effectively failed. Fire SIM fallback for both.
      backendReachable = false;
      console.log('[Countdown] STEP 2 FAILED (backend unreachable):', err?.response?.data?.message || err?.message);
      setDispatchStatus(prev => ({ ...prev, module68: 'failed' }));
    }

    // ═══ STEP 3: Multi-channel dispatch (WhatsApp Cloud API + Email + Push) ═══
    let backendSucceeded = false;
    let smsSentViaBackend = false;
    console.log('[Countdown] STEP 3: Calling dispatchAlert (WhatsApp + Push + Email)...');
    try {
      // Batch 11: RTK Query mutation. Invalidates 'Emergency' tag.
      const response = await dispatchAlert({
        userId: user?.id,
        userName: user?.fullName,
        incidentId: incident?.id,
        acknowledgeUrl,
        latitude: realLat,
        longitude: realLng,
        address: address || incident?.address,
        severity: evaluatedSeverity,     // ← CHANGED: was `severity` (stale state), now uses ML result
        contacts: dispatchContacts,
      }).unwrap();
      console.log('[Countdown] STEP 3: dispatchAlert succeeded:', JSON.stringify(response?.channels));  // ← NEW
      setBackendChannels(response?.channels);
      setIsDevMode(response?.devMode ?? true);
      const respChannels = response?.channels;

      const anySent = respChannels &&
        (respChannels.push.status === 'SENT' ||
         respChannels.sms.status === 'SENT' ||
         respChannels.email.status === 'SENT' ||
         respChannels.whatsapp?.status === 'SENT');

      if (anySent) {
        backendSucceeded = true;
        // True only if SMS was actually sent AND RoboSMS is configured (not in dev mode).
        // This is the signal the SIM-SMS fallback uses to decide whether to fire.
        smsSentViaBackend = respChannels.sms.status === 'SENT' && !respChannels.sms.devMode;
        setDispatchStatus(prev => ({
          ...prev,
          backend: 'sent',
          push: respChannels.push.status === 'SENT' ? 'sent' : 'failed',
          sms: respChannels.sms.status === 'SENT' ? 'sent' : (respChannels.sms.devMode ? 'pending' : 'failed'),
          email: respChannels.email.status === 'SENT' ? 'sent' : (respChannels.email.devMode ? 'failed' : 'failed'),
          whatsapp: respChannels.whatsapp?.status === 'SENT' ? 'sent' : (respChannels.whatsapp?.devMode ? 'pending' : 'failed'),
        }));
      } else {
        setDispatchStatus(prev => ({
          ...prev, backend: 'failed', push: 'failed', email: 'failed', sms: 'pending', whatsapp: 'failed',
        }));
      }
    } catch (err: any) {
      console.error('[Countdown] STEP 3: dispatchAlert FAILED:', err?.response?.data || err?.message || err);  // ← NEW
      setDispatchStatus(prev => ({
        ...prev, backend: 'failed', push: 'failed', email: 'failed', sms: 'pending', whatsapp: 'failed',
      }));
    }

    // ═══ STEP 4: Direct background SMS (device-side fallback — ONLY when RoboSMS failed) ═══
    // CRITICAL: Gate on roboSmsSucceeded (from STEP 2 response), NOT on smsSentViaBackend
    // or backendReachable. The mobile must send SIM SMS if and only if the backend's
    // RoboSMS actually failed (missing creds, API error, or backend unreachable).
    //   - Internet + RoboSMS API OK    → roboSmsSucceeded=true  → SKIP SIM SMS
    //   - Internet + RoboSMS API fail  → roboSmsSucceeded=false → SEND SIM SMS
    //   - No internet (trigger failed) → roboSmsSucceeded=false → SEND SIM SMS
    let autoSmsSent = false;
    const backendSmsFailed = !roboSmsSucceeded;
    console.log(`[Countdown] STEP 4: backendSmsFailed=${backendSmsFailed} (roboSmsSucceeded=${roboSmsSucceeded})`);

    if (dispatchContacts.length > 0 && backendSmsFailed) {
      const backendBase = (api.defaults.baseURL || '').replace(/\/api\/?$/, '').replace(/\/$/, '');

      const fullAckUrl = acknowledgeUrl
        ? (acknowledgeUrl.startsWith('http') ? acknowledgeUrl : `${backendBase}${acknowledgeUrl}`)
        : null;

      const cleanLoc = (address || incident?.address || `${realLat.toFixed(4)}, ${realLng.toFixed(4)}`)
        .replace(/[A-Z0-9]{2,8}\+[A-Z0-9]{2,8}[,\s]*/gi, '')
        .replace(/,\s*,+/g, ', ')
        .replace(/^[\s,]+|[\s,]+$/g, '')
        .trim();

      const ackLine = fullAckUrl ? `\nTrack: ${fullAckUrl}` : '';
      const smsMessage = `[ResQDrive ALERT] ${user?.fullName || 'Driver'} accident (${severity}).\nLoc: ${cleanLoc}\nMap: https://maps.google.com/?q=${realLat.toFixed(4)},${realLng.toFixed(4)}${ackLine}`;
      // Try background auto-SMS first (react-native-direct-sms)
      try {
        const smsResult = await sendBulkBackgroundSMS(dispatchContacts, smsMessage);
        autoSmsSent = smsResult.sent > 0;
        if (autoSmsSent) {
          setDispatchStatus(prev => ({ ...prev, sms: 'sent' }));
        }
      } catch (err) {
      }

      // If auto-SMS failed AND backend also failed → open SMS app as last resort
      if (!autoSmsSent && !backendSucceeded) {
        try {
          const isAvailable = await Sms.isAvailableAsync();
          if (isAvailable && dispatchContacts.length > 0) {
            setDispatchStatus(prev => ({ ...prev, sms: 'sending' }));
            const phoneNumbers = dispatchContacts.map(c => c.phoneNumber);
            await Sms.sendSMSAsync(phoneNumbers, smsMessage);
            setDispatchStatus(prev => ({ ...prev, sms: 'sent-via-device' }));
          } else {
            setDispatchStatus(prev => ({ ...prev, sms: 'failed' }));
          }
        } catch (err) {
          setDispatchStatus(prev => ({ ...prev, sms: 'failed' }));
        }
      } else if (!autoSmsSent && backendSucceeded) {
        setDispatchStatus(prev => ({ ...prev, sms: 'failed' }));
      }
    }

    // ═══ STEP 4.5: Direct Phone Call — only if RoboCall FAILED ═══
    // CRITICAL: Gate on roboCallSucceeded (from STEP 2 response), NOT on backendReachable.
    //   - Internet + RoboCall API OK    → roboCallSucceeded=true  → SKIP SIM call
    //   - Internet + RoboCall API fail  → roboCallSucceeded=false → CALL primary from SIM
    //   - No internet (trigger failed)  → roboCallSucceeded=false → CALL primary from SIM
    if (dispatchContacts.length > 0 && dispatchContacts[0]?.phoneNumber) {
      if (!roboCallSucceeded) {
        // RoboCall failed — call primary contact instantly from mobile SIM
        const primaryTarget = dispatchContacts[0];
        console.log(`[Countdown] STEP 4.5: RoboCall failed — calling primary ${primaryTarget.name} from SIM`);
        try {
          await makeDirectPhoneCall(primaryTarget.phoneNumber);
        } catch (callErr) {
          // Call failed — SOS escalation will handle subsequent contacts
        }
      } else {
        console.log('[Countdown] STEP 4.5: RoboCall succeeded — skipping SIM call to primary');
      }
    }

    // ═══ STEP 5: Local push notification on device ═══
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'ResQDrive Emergency Alert',
          body: `Emergency alert dispatched! Live GPS tracking active. Acknowledgement link sent to contacts.`,
          sound: true,
          data: { mapsLink, severity },
        },
        trigger: (Platform.OS === 'android' ? { channelId: 'emergency-alerts' } : null) as any,
      });
    } catch (e) {
    }

    // ═══ STEP 6: Show dispatch summary for 3 seconds, then navigate to SOS ═══
    setDispatchComplete(true);
    hapticSuccess();
    setTimeout(() => {
      navigation.replace('SOS', {
        severity: severity.toLowerCase(),
        incidentId: incident?.id || null,
        sessionId: emergencyNotificationResult?.sessionId || null,
        shareToken: emergencyNotificationResult?.shareToken || null,
        // If RoboCall worked → skip primary (already called) → start with index 1
        // If RoboCall failed → STEP 4.5 already called primary from SIM → start with index 1
        initialContactIndex: 1,
        // Tell SOS screen whether RoboCall succeeded:
        //   true  → disable 60s SIM countdown (backend's scheduler handles RoboCall escalation every 45s)
        //   false → enable 60s SIM countdown (mobile handles escalation via SIM calls)
        robocallSucceeded: roboCallSucceeded,
      });
    }, 3000);
  }, [contacts, user, severity, latitude, longitude, navigation, dispatch, createIncident, triggerEmergency, dispatchAlert]);

  const handleImmediateHelp = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    VoiceCommandService.stopListening();
    handleTimeout();
  }, [handleTimeout]);

  const cancelCallbackRef = useRef(handleCancel);
  const timeoutCallbackRef = useRef(handleTimeout);

  useEffect(() => {
    cancelCallbackRef.current = handleCancel;
    timeoutCallbackRef.current = handleTimeout;
  }, [handleCancel, handleTimeout]);

  useEffect(() => {
    // Release the microphone from crash detection so speech recognizer gets exclusive access
    CrashSoundDetectionService.stopMonitoring();

    // Small delay to let the native mic resource fully release before starting speech recognition
    const startDelay = setTimeout(() => {
      VoiceCommandService.startListening();
    }, 600);

    VoiceCommandService.subscribeToCallbacks(
      () => {
        cancelCallbackRef.current('VOICE');
      },
      () => {
        timeoutCallbackRef.current();
      },
      () => {},
      () => {},
      () => {}
    );

    return () => {
      clearTimeout(startDelay);
      // Stop voice, restart crash monitoring
      VoiceCommandService.stopListening();
      CrashSoundDetectionService.startMonitoring();
    };
  }, []);

  useEffect(() => {
    // CRITICAL FIX: Use empty deps [] so the interval is only created ONCE on mount.
    // Previously deps were [handleTimeout], which caused the interval to be
    // recreated every time handleTimeout changed (every render after contacts
    // update). When the timer hit 0 and handleTimeout ran, it updated contacts
    // → handleTimeout recreated → useEffect re-ran → new interval created →
    // secondsLeft was 0 → new interval's first tick immediately called
    // handleTimeout again → infinite loop of duplicate dispatches.
    //
    // Now we use timeoutCallbackRef.current() which always points to the
    // latest handleTimeout (updated by the ref-syncing useEffect below).
    intervalRef.current = setInterval(() => {
      setSecondsLeft((prev: number) => {
        if (prev <= 1) {
          if (intervalRef.current) clearInterval(intervalRef.current);
          timeoutCallbackRef.current();
          return 0;
        }
        hapticLight();
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, []);

  if (isCancelled) {
    return (
      <SafeAreaView style={styles.cancelledContainer}>
        <View style={StyleSheet.absoluteFillObject}>
          <View style={[StyleSheet.absoluteFillObject, { backgroundColor: darkColors.background }]} />
          <View style={[StyleSheet.absoluteFillObject, styles.cancelledGrad]} />
        </View>
        <Animated.View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', opacity: fadeAnim }}>
          <Ionicons name="checkmark-circle" size={68} color={colors.success[500]} style={{ marginBottom: 16 }} />
          <Text style={styles.cancelledText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Marked as false alarm</Text>
        </Animated.View>
      </SafeAreaView>
    );
  }

  if (isDispatching && !dispatchComplete) {
    const statusIcon = (s: string) => {
      if (s === 'sent' || s === 'sent-via-device' || s === 'triggered' || s === 'logged') return 'checkmark-circle';
      if (s === 'sending') return 'hourglass-outline';
      if (s === 'failed') return 'close-circle';
      return 'pause-circle-outline';
    };
    const statusText = (s: string, devMode?: boolean) => {
      if (s === 'sent') return 'Sent';
      if (s === 'sent-via-device') return 'App opened — tap Send';
      if (s === 'triggered') return 'Escalation started';
      if (s === 'logged') return 'Logged';
      if (s === 'sending') return 'Sending...';
      if (s === 'failed') return devMode ? 'Dev mode (not configured)' : 'Failed';
      return 'Pending';
    };

    return (
      <SafeAreaView style={styles.container}>
        <View style={StyleSheet.absoluteFillObject}>
          <View style={[StyleSheet.absoluteFillObject, { backgroundColor: darkColors.background }]} />
          <View style={[StyleSheet.absoluteFillObject, styles.gradTop]} />
          <View style={[StyleSheet.absoluteFillObject, styles.gradBottom]} />
        </View>
        <Animated.View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', opacity: fadeAnim, paddingHorizontal: 24 }}>
          <Ionicons name="warning-outline" size={24} color={darkColors.text} />
          <Text style={styles.dispatchingText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Dispatching Emergency Alert</Text>
                    {isDevMode && (
            <Text style={styles.devModeBanner} allowFontScaling={true} maxFontSizeMultiplier={1.5}>DEV MODE: Some channels not configured. Real delivery limited.
            </Text>
          )}

          <View style={styles.statusList}>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.backend)} size={14} color={darkColors.text} /> Backend Dispatch: {statusText(dispatchStatus.backend)}
            </Text>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.push)} size={14} color={darkColors.text} /> Push Notification: {statusText(dispatchStatus.push, backendChannels?.push?.devMode)}
            </Text>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.sms)} size={14} color={darkColors.text} /> SMS: {statusText(dispatchStatus.sms, backendChannels?.sms?.devMode)}
            </Text>
                        <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.whatsapp)} size={14} color={darkColors.text} /> WhatsApp: {statusText(dispatchStatus.whatsapp, backendChannels?.whatsapp?.devMode)}
            </Text>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.email)} size={14} color={darkColors.text} /> Email: {statusText(dispatchStatus.email, backendChannels?.email?.devMode)}
            </Text>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.incident)} size={14} color={darkColors.text} /> Incident Log: {statusText(dispatchStatus.incident)}
            </Text>
            <Text style={styles.statusRow} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              <Ionicons name={statusIcon(dispatchStatus.module68)} size={14} color={darkColors.text} /> Contact Escalation: {statusText(dispatchStatus.module68)}
            </Text>
          </View>

          {dispatchStatus.sms === 'sent-via-device' && (
            <Text style={styles.smsHint} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Your SMS app opened. Tap "Send" to deliver the alert to your contacts.
            </Text>
          )}
        </Animated.View>
      </SafeAreaView>
    );
  }

  if (isDispatching && dispatchComplete) {
    const allGood = dispatchStatus.backend === 'sent' || dispatchStatus.sms === 'sent-via-device';
    return (
      <SafeAreaView style={styles.container}>
        <View style={StyleSheet.absoluteFillObject}>
          <View style={[StyleSheet.absoluteFillObject, { backgroundColor: darkColors.background }]} />
          <View style={[StyleSheet.absoluteFillObject, styles.gradBottom]} />
        </View>
        <Animated.View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', opacity: fadeAnim, paddingHorizontal: 24 }}>
          <Ionicons name={allGood ? "checkmark-circle" : "warning-outline"} size={48} color={darkColors.text} />
          <Text style={styles.completeTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            {allGood ? 'Alert Dispatched' : 'Partially Dispatched'}
          </Text>
          <Text style={styles.completeSubtext} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            {allGood
              ? 'Emergency contacts have been notified. Live GPS tracking is active. Escalation started.'
              : 'Some channels failed. Your contacts may still receive the alert via other channels.'}
          </Text>
          <Text style={styles.redirectHint} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Redirecting to SOS screen...</Text>
        </Animated.View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      {/* Background gradient layers */}
      <View style={StyleSheet.absoluteFillObject}>
        <View style={[StyleSheet.absoluteFillObject, { backgroundColor: darkColors.background }]} />
        <View style={[StyleSheet.absoluteFillObject, styles.gradTop]} />
        <View style={[StyleSheet.absoluteFillObject, styles.gradBottom]} />
        <View style={[StyleSheet.absoluteFillObject, styles.gradCenter]} />
      </View>

      <Animated.View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, opacity: fadeAnim }}>
        <Text style={styles.warningLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>POSSIBLE ACCIDENT DETECTED</Text>

        <Animated.View style={[styles.numberCircle, { transform: [{ scale: pulseAnim }] }]}>
          <View style={[StyleSheet.absoluteFillObject, styles.numberCircleGrad]} />
          <Text style={styles.countdownNumber} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{secondsLeft}</Text>
        </Animated.View>

        <Text style={styles.subLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
          Emergency alert will be sent automatically in {secondsLeft} second{secondsLeft !== 1 ? 's' : ''}
        </Text>

        {/* I AM OK CANCEL Button */}
        <TouchableOpacity
          style={styles.cancelBtn}
          onPress={() => handleCancel('BUTTON')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="I am OK Cancel"
        >
          <Ionicons name="checkmark-circle-outline" size={22} color={darkColors.text} style={{ marginRight: 8 }} />
          <Text style={styles.cancelBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>I AM OK CANCEL</Text>
        </TouchableOpacity>

        {/* HELP NEEDED Button */}
        <TouchableOpacity
          style={styles.helpNeededBtn}
          onPress={handleImmediateHelp}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Help Needed"
        >
          <Ionicons name="alert-circle" size={22} color={darkColors.text} style={{ marginRight: 8 }} />
          <Text style={styles.helpNeededBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>HELP NEEDED</Text>
        </TouchableOpacity>

        <Text style={styles.voiceHint} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
          You can also say "I am OK" or "Cancel"
        </Text>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: darkColors.background,
  },
  gradTop: { top: 0, height: 400, backgroundColor: tints.dangerSubtle },
  gradBottom: { bottom: 0, height: 400, backgroundColor: tints.dangerSubtle },
  gradCenter: { top: '30%', height: 300, backgroundColor: tints.dangerSubtle },
  warningLabel: {
    color: colors.danger[400],
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: 2,
    marginBottom: 36,
    textAlign: 'center',
  },
  numberCircle: {
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: colors.danger[500],
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 40,
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.7,
    shadowRadius: 40,
    elevation: 12,
    borderWidth: 2,
    borderColor: tints.dangerErrorBorder,
  },
  numberCircleGrad: {
    borderRadius: 100,
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  countdownNumber: {
    fontSize: 96,
    fontWeight: 'bold',
    color: darkColors.text,
  },
  subLabel: {
    color: darkColors.textSecondary,
    fontSize: 16,
    fontWeight: '500',
    textAlign: 'center',
    marginBottom: 36,
    lineHeight: 24,
  },
  cancelBtn: {
    backgroundColor: darkColors.surfaceElevated,
    borderWidth: 1.5,
    borderColor: darkColors.border,
    paddingVertical: 18,
    paddingHorizontal: 32,
    borderRadius: 16,
    marginBottom: 14,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.neutral[950],
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 4,
  },
  cancelBtnText: {
    color: darkColors.text,
    fontSize: 17,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  helpNeededBtn: {
    backgroundColor: colors.danger[500],
    paddingVertical: 18,
    paddingHorizontal: 32,
    borderRadius: 16,
    marginBottom: 18,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 6,
  },
  helpNeededBtnText: {
    color: darkColors.text,
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: 1,
  },
  voiceHint: {
    color: darkColors.textTertiary,
    fontSize: 14,
    textAlign: 'center',
  },
  dispatchingIcon: {
    fontSize: 60,
    marginBottom: 20,
  },
  dispatchingText: {
    color: darkColors.text,
    fontSize: 18,
    fontWeight: '600',
  },
    statusList: {
    marginTop: 32,
    paddingHorizontal: 20,
    paddingVertical: 16,
    backgroundColor: tints.glassCard,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    width: '100%',
  },
  statusRow: {
    color: darkColors.text,
    fontSize: 14,
    paddingVertical: 6,
    fontFamily: 'monospace',
  },
  smsHint: {
    color: colors.warning[300],
    fontSize: 13,
    textAlign: 'center',
    marginTop: 20,
    paddingHorizontal: 20,
    lineHeight: 20,
  },
  completeIcon: {
    fontSize: 64,
    marginBottom: 16,
  },
  completeTitle: {
    color: darkColors.text,
    fontSize: 22,
    fontWeight: 'bold',
    marginBottom: 12,
  },
  completeSubtext: {
    color: darkColors.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
  },
  redirectHint: {
    color: darkColors.textTertiary,
    fontSize: 12,
  },
  cancelledContainer: {
    flex: 1,
    backgroundColor: darkColors.background,
  },
  cancelledGrad: { top: 0, height: '100%', backgroundColor: tints.successSubtle },
  cancelledIcon: {
    fontSize: 60,
    marginBottom: 16,
  },
  cancelledText: {
    color: darkColors.text,
    fontSize: 18,
    fontWeight: '600',
  },
  devSimRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
    marginTop: 16,
  },
  devSimBtn: {
    backgroundColor: darkColors.surfaceElevated,
    borderColor: darkColors.surfaceElevated,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  devSimText: {
    color: darkColors.text,
    fontSize: 12,
    fontWeight: 'bold',
  },
    devModeBanner: {
    color: colors.warning[300],
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 16,
    paddingHorizontal: 20,
  },
});