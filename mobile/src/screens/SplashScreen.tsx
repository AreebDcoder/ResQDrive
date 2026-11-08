import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  StatusBar,
  StyleSheet,
  Text,
  Image,
  View,
} from 'react-native';
import { useDispatch } from 'react-redux';
import { loginSuccess, logoutAction, setLoading } from '../store/slices/authSlice';
import api from '../api/axios';
import { getItemAsync, setItemAsync, deleteItemAsync } from '../utils/secureStorage';
import { colors, darkColors, tints } from '../theme/tokens';


function AnimatedDot({ index }: { index: number }) {
  const offset = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(offset, {
          toValue: -10,
          duration: 400,
          delay: index * 150,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(offset, {
          toValue: 0,
          duration: 400,
          delay: index * 150,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, []);

  return (
    <Animated.View
      style={[styles.dot, { transform: [{ translateY: offset }] }]}
    />
  );
}

export default function SplashScreen() {
  const dispatch = useDispatch();

  // Animation values
  const logoScale = useRef(new Animated.Value(0.6)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const titleTranslateY = useRef(new Animated.Value(20)).current;
  const titleOpacity = useRef(new Animated.Value(0)).current;
  const subtitleOpacity = useRef(new Animated.Value(0)).current;
  const ringScale = useRef(new Animated.Value(0.7)).current;
  const ringOpacity = useRef(new Animated.Value(0.6)).current;

  // Batch 7 Phase 4: Respect Reduce Motion accessibility setting
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => subscription.remove();
  }, []);

  // Entrance animation sequence
  useEffect(() => {
    // Skip decorative entrance animation when Reduce Motion is enabled.
    // The ring pulse loop and AnimatedDot loaders below are functional indicators
    // and remain running per a11y guidance.
    if (reduceMotion) {
      ringScale.setValue(1.0);
      ringOpacity.setValue(0.8);
      logoScale.setValue(1);
      logoOpacity.setValue(1);
      titleTranslateY.setValue(0);
      titleOpacity.setValue(1);
      subtitleOpacity.setValue(1);
      return;
    }
    Animated.sequence([
      // Ring pulses in
      Animated.parallel([
        Animated.spring(ringScale, {
          toValue: 1.0,
          friction: 4,
          tension: 40,
          useNativeDriver: true,
        }),
        Animated.timing(ringOpacity, {
          toValue: 0.8,
          duration: 500,
          useNativeDriver: true,
        }),
      ]),
      // Logo scales in
      Animated.parallel([
        Animated.spring(logoScale, {
          toValue: 1,
          friction: 4,
          tension: 40,
          useNativeDriver: true,
        }),
        Animated.timing(logoOpacity, {
          toValue: 1,
          duration: 500,
          useNativeDriver: true,
        }),
      ]),
      // Title slides up
      Animated.parallel([
        Animated.timing(titleTranslateY, {
          toValue: 0,
          duration: 500,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(titleOpacity, {
          toValue: 1,
          duration: 500,
          useNativeDriver: true,
        }),
      ]),
      // Subtitle fades in
      Animated.timing(subtitleOpacity, {
        toValue: 1,
        duration: 400,
        useNativeDriver: true,
      }),
    ]).start();
  }, [reduceMotion]);
  // Ring pulse loop — starts AFTER entrance animation completes
  useEffect(() => {
    const timer = setTimeout(() => {
      Animated.loop(
        Animated.sequence([
          Animated.timing(ringScale, {
            toValue: 1.15,
            duration: 1500,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(ringScale, {
            toValue: 0.95,
            duration: 1500,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      ).start();

      Animated.loop(
        Animated.sequence([
          Animated.timing(ringOpacity, {
            toValue: 0.2,
            duration: 1500,
            useNativeDriver: true,
          }),
          Animated.timing(ringOpacity, {
            toValue: 0.6,
            duration: 1500,
            useNativeDriver: true,
          }),
        ]),
      ).start();
    }, 3000);

    return () => clearTimeout(timer);
  }, []);
  // Auth session check: restore cached user session immediately so app restart stays logged in
  useEffect(() => {
    let isMounted = true;

    const checkSession = async () => {
      try {
        const storedUser = await getItemAsync('userProfile');
        const accessToken = await getItemAsync('accessToken');
        const refreshToken = await getItemAsync('refreshToken');

        if (!refreshToken && !accessToken) {
          if (isMounted) dispatch(logoutAction());
          return;
        }

        // 1. Immediately restore cached session into Redux — user stays logged in across app restarts
        if (storedUser) {
          try {
            const parsedUser = JSON.parse(storedUser);
            if (isMounted) {
              dispatch(loginSuccess({ accessToken: accessToken || '', user: parsedUser }));
            }
          } catch {
            // parsing fallback
          }
        }

        // 2. Validate/refresh session with server in background without blocking or force-logging out
        let currentAccessToken = accessToken;
        if (!currentAccessToken && refreshToken) {
          try {
            const refreshRes = await api.post(
              '/auth/refresh',
              {},
              {
                headers: { Authorization: `Bearer ${refreshToken}` },
                timeout: 8000,
              },
            );
            currentAccessToken = refreshRes.data.accessToken;
            if (currentAccessToken) {
              await setItemAsync('accessToken', currentAccessToken);
            }
            if (refreshRes.data.refreshToken) {
              await setItemAsync('refreshToken', refreshRes.data.refreshToken);
            }
          } catch (refErr: any) {
            // ONLY log out if the backend explicitly returned a 401 Unauthorized
            if (refErr.response?.status === 401) {
              await deleteItemAsync('accessToken');
              await deleteItemAsync('refreshToken');
              await deleteItemAsync('userProfile');
              if (isMounted) dispatch(logoutAction());
              return;
            }
            // For temporary network glitches or offline state, PRESERVE the active session
            console.log('[Splash] Refresh deferred due to network state, preserved cached session');
            return;
          }
        }

        // 3. Sync profile update if reachable
        if (currentAccessToken) {
          try {
            const profileResponse = await api.get('/users/me', {
              headers: { Authorization: `Bearer ${currentAccessToken}` },
              timeout: 5000,
            });
            await setItemAsync('userProfile', JSON.stringify(profileResponse.data));
            if (isMounted) {
              dispatch(loginSuccess({ accessToken: currentAccessToken, user: profileResponse.data }));
            }
          } catch (profileErr: any) {
            // If explicit 401, token might need a refresh
            if (profileErr.response?.status === 401 && refreshToken) {
              try {
                const retryRefresh = await api.post(
                  '/auth/refresh',
                  {},
                  {
                    headers: { Authorization: `Bearer ${refreshToken}` },
                    timeout: 6000,
                  },
                );
                const newAccess = retryRefresh.data.accessToken;
                await setItemAsync('accessToken', newAccess);
                if (retryRefresh.data.refreshToken) {
                  await setItemAsync('refreshToken', retryRefresh.data.refreshToken);
                }
                const retryProfile = await api.get('/users/me', {
                  headers: { Authorization: `Bearer ${newAccess}` },
                });
                await setItemAsync('userProfile', JSON.stringify(retryProfile.data));
                if (isMounted) {
                  dispatch(loginSuccess({ accessToken: newAccess, user: retryProfile.data }));
                }
              } catch (retryErr: any) {
                if (retryErr.response?.status === 401) {
                  await deleteItemAsync('accessToken');
                  await deleteItemAsync('refreshToken');
                  await deleteItemAsync('userProfile');
                  if (isMounted) dispatch(logoutAction());
                }
              }
            }
          }
        }
      } catch (error) {
        // Unexpected storage errors: keep cached session
      } finally {
        if (isMounted) dispatch(setLoading(false));
      }
    };

    checkSession();
    return () => {
      isMounted = false;
    };
  }, [dispatch]);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={darkColors.background} />

      {/* Background ambient glow */}
      <View style={styles.bgGlow1} />
      <View style={styles.bgGlow2} />

      {/* Pulsing ring */}
      <Animated.View
        style={[
          styles.pulseRing,
          {
            transform: [{ scale: ringScale }],
            opacity: ringOpacity,
          },
        ]}
      />

      {/* Logo container */}
      <Animated.View
        style={[
          styles.logoBox,
          {
            transform: [{ scale: logoScale }],
            opacity: logoOpacity,
          },
        ]}
      >
             <Image
          source={require('../../assets/splash.png')}
          style={styles.logoImage}
          resizeMode="contain"
        />
      </Animated.View>

      {/* Brand title */}
      <Animated.View
        style={[
          styles.titleContainer,
          {
            transform: [{ translateY: titleTranslateY }],
            opacity: titleOpacity,
          },
        ]}
      >
        <Text style={styles.title} accessibilityRole="header" allowFontScaling={true} maxFontSizeMultiplier={1.5}>
          ResQ<Text style={styles.highlight} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Drive</Text>
        </Text>
      </Animated.View>

      {/* Tagline */}
      <Animated.Text style={[styles.subtitle, { opacity: subtitleOpacity }]}>
        Emergency Response & Accident Detection
      </Animated.Text>

      {/* Loading dots */}
      <View style={styles.dotsRow}>
        {[0, 1, 2].map((i) => (
          <AnimatedDot key={i} index={i} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: darkColors.background,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bgGlow1: {
    position: 'absolute',
    top: -80,
    left: '12%',
    right: '12%',
    height: 280,
    borderRadius: 140,
    backgroundColor: tints.dangerSubtle,
  },
  bgGlow2: {
    position: 'absolute',
    bottom: 120,
    right: -60,
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: tints.infoSubtle,
  },
  pulseRing: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 2,
    borderColor: colors.danger[500],
  },
  logoBox: {
    width: 96,
    height: 96,
    borderRadius: 28,
    backgroundColor: tints.dangerLight,
    borderWidth: 1.5,
    borderColor: tints.dangerMedium,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 28,
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 20,
    elevation: 8,
  },
  logoInner: {
    width: 64,
    height: 64,
    borderRadius: 18,
    backgroundColor: tints.dangerLight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  logoIcon: {
    fontSize: 32,
  },
  titleContainer: {
    marginBottom: 8,
  },
  title: {
    fontSize: 40,
    fontWeight: '800',
    color: darkColors.text,
    letterSpacing: 1.5,
  },
  highlight: {
    color: colors.danger[500],
  },
  subtitle: {
    fontSize: 14,
    color: darkColors.textSecondary,
    marginTop: 6,
    textAlign: 'center',
    paddingHorizontal: 40,
    letterSpacing: 0.3,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 48,
    gap: 10,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.danger[500],
  },
    logoImage: {
    width: 60,
    height: 60,
    borderRadius: 14,
  },
});