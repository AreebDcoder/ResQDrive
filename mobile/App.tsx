// @react-native-firebase auto-initializes natively from google-services.json.
// No manual firebase.initializeApp() is needed or wanted here.
import 'react-native-gesture-handler';
import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Provider, useSelector } from 'react-redux';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';
import { Platform, PermissionsAndroid, View } from 'react-native';

import { store, RootState } from './src/store/store';
import Navigation from './src/navigation';
import NotificationBanner from './src/components/NotificationBanner';
import OfflineBanner from './src/components/OfflineBanner';
import { DrivingNotificationService } from './src/services/drivingNotificationService';
import { FCMService } from './src/services/fcmService';
import { ErrorBoundary } from './src/components/ErrorBoundary';
import { ThemeProvider } from './src/theme/ThemeProvider';
import { useTheme } from './src/theme/useTheme';
import { ToastProvider } from './src/components/ui/Toast';

import { notificationsApi } from './src/store/api/notificationsApi';

// Configure how notifications appear when the app is in the foreground
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const isDrivingMode =
      notification.request.identifier === 'driving-mode-persistent-alert' ||
      notification.request.content.data?.type === 'driving-mode' ||
      notification.request.content.title?.toLowerCase().includes('driving mode');

    return {
      // Don't show disruptive heads-up banner for persistent background driving mode:
      shouldShowAlert: !isDrivingMode,
      shouldShowBanner: !isDrivingMode,
      shouldShowList: true, // Keep it visible in the notification drawer
      shouldPlaySound: !isDrivingMode,
      shouldSetBadge: false,
    };
  },
});

// Create Android notification channel (required for Android 8+)
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync('emergency-alerts', {
    name: 'Emergency Alerts',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#FF0000',
    sound: 'default',
    enableLights: true,
    enableVibrate: true,
    showBadge: true,
  });
}

// Global push notifications & FCM lifecycle listener
function FCMNotificationTracker() {
  const isAuthenticated = useSelector((state: RootState) => state.auth.isAuthenticated);

  useEffect(() => {
    // 1. Setup foreground push listeners
    const unsubscribe = FCMService.setupFCMListeners();

    // 2. Request permission and register token with backend when user is logged in
    if (isAuthenticated) {
      FCMService.registerDeviceWithBackend().catch(() => {});
    }

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [isAuthenticated]);

  return null;
}

// Root-level component that manages persistent Driving Mode notification across all screens
function DrivingModeNotificationTracker() {
  const isAuthenticated = useSelector((state: RootState) => state.auth.isAuthenticated);
  const { data: preferences } = notificationsApi.useGetPreferencesQuery(undefined, {
    skip: !isAuthenticated,
  });
  const legacyDrivingMode = useSelector(
    (state: RootState) => state.notifications.preferences?.drivingModeEnabled
  );
  const drivingModeEnabled = preferences?.drivingModeEnabled ?? legacyDrivingMode;

  useEffect(() => {
    if (drivingModeEnabled) {
      DrivingNotificationService.startNotification();
    } else {
      DrivingNotificationService.stopNotification();
    }
  }, [drivingModeEnabled]);

  return null;
}

// StatusBar that respects theme
function ThemedStatusBar() {
  const { theme } = useTheme();
  return <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />;
}

// Global container that prevents Android navigation buttons (◁ ○ □) from overlapping app controls
function SafeAppContainer({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, paddingBottom: insets.bottom, backgroundColor: '#0A0A0F' }}>
      {children}
    </View>
  );
}

const GHRootView = GestureHandlerRootView as any;

export default function App() {
  return (
    <GHRootView style={{ flex: 1 }}>
      <ErrorBoundary>
        <Provider store={store}>
          <ThemeProvider>
            <ToastProvider>
              <SafeAreaProvider>
                <SafeAppContainer>
                  <OfflineBanner />
                  <FCMNotificationTracker />
                  <DrivingModeNotificationTracker />
                  <Navigation />
                  <NotificationBanner />
                  <ThemedStatusBar />
                </SafeAppContainer>
              </SafeAreaProvider>
            </ToastProvider>
          </ThemeProvider>
        </Provider>
      </ErrorBoundary>
    </GHRootView>
  );
}
