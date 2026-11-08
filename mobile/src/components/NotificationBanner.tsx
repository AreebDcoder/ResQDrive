import React, { useEffect, useState, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Linking,
  Animated,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, darkColors, tints } from '../theme/tokens';

export default function NotificationBanner() {
  const insets = useSafeAreaInsets();
  const [notification, setNotification] = useState<{
    title: string;
    body: string;
    mapsLink?: string;
    isDrivingMode?: boolean;
  } | null>(null);

  const slideAnim = useRef(new Animated.Value(-200)).current;
  const dismissTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    // 1. Listen for incoming foreground push & local notifications
    const receivedSub = Notifications.addNotificationReceivedListener((incoming) => {
      const title = incoming.request.content.title || '';
      const body = incoming.request.content.body || '';
      const data = (incoming.request.content.data || {}) as Record<string, any>;
      const identifier = incoming.request.identifier;

      const isDrivingMode =
        identifier === 'driving-mode-persistent-alert' ||
        data?.type === 'driving-mode' ||
        title.toLowerCase().includes('driving mode');

      setNotification({
        title: title || (isDrivingMode ? '🛡️ Driving Mode Active' : '🚨 Emergency Alert'),
        body: body || (isDrivingMode ? 'Crash sensor tracking is running in the background.' : 'An emergency alert was dispatched.'),
        mapsLink: data?.mapsLink as string | undefined,
        isDrivingMode,
      });

      // Clear any prior auto-dismiss timer
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }

      // Slide banner smoothly down into view below device status bar / notch
      const targetY = Math.max(insets.top + 8, 48);
      Animated.spring(slideAnim, {
        toValue: targetY,
        useNativeDriver: true,
        speed: 14,
        bounciness: 5,
      }).start();

      // If this is a driving mode informational status, auto-dismiss after 4.5 seconds
      if (isDrivingMode) {
        dismissTimerRef.current = setTimeout(() => {
          hideBanner();
        }, 4500);
      }
    });

    // 2. Listen for notification click responses
    const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const mapsLink = response.notification.request.content.data?.mapsLink as string | undefined;
      if (mapsLink) {
        Linking.openURL(mapsLink).catch(() => {});
      }
    });

    return () => {
      receivedSub.remove();
      responseSub.remove();
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
      }
    };
  }, [insets.top]);

  const hideBanner = () => {
    Animated.timing(slideAnim, {
      toValue: -200,
      duration: 250,
      useNativeDriver: true,
    }).start(() => setNotification(null));
  };

  const handleOpenMap = () => {
    if (notification?.mapsLink) {
      Linking.openURL(notification.mapsLink).catch(() => {});
    }
    hideBanner();
  };

  if (!notification) return null;

  const isDrivingMode = notification.isDrivingMode;
  const accentColor = colors.danger[500];
  const borderColor = colors.danger[500];

  return (
    <Animated.View
      style={[
        styles.bannerContainer,
        {
          borderColor,
          shadowColor: accentColor,
          transform: [{ translateY: slideAnim }],
        },
      ]}
    >
      <View style={styles.contentRow}>
        <View
          style={[
            styles.iconWrapper,
            { backgroundColor: 'rgba(229, 57, 53, 0.15)' },
          ]}
        >
          <Ionicons
            name={isDrivingMode ? 'shield-checkmark' : 'warning'}
            size={24}
            color={accentColor}
          />
        </View>

        <View style={styles.textColumn}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {notification.title}
            </Text>
            {isDrivingMode && (
              <View style={styles.activePill}>
                <View style={styles.pulseDot} />
                <Text style={styles.activePillText}>ARMED</Text>
              </View>
            )}
          </View>
          <Text style={styles.body} numberOfLines={2}>
            {notification.body}
          </Text>
        </View>

        <TouchableOpacity
          style={styles.closeBtn}
          onPress={hideBanner}
          accessibilityRole="button"
          accessibilityLabel="Dismiss banner"
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Ionicons name="close" size={18} color={darkColors.textTertiary} />
        </TouchableOpacity>
      </View>

      {notification.mapsLink && (
        <View style={styles.btnRow}>
          <TouchableOpacity style={styles.actionBtn} onPress={handleOpenMap} accessibilityRole="button">
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="location" size={16} color={darkColors.text} style={{ marginRight: 6 }} />
              <Text style={styles.actionBtnText}>View Location Map</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity style={styles.dismissBtn} onPress={hideBanner} accessibilityRole="button">
            <Text style={styles.dismissBtnText}>Dismiss</Text>
          </TouchableOpacity>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bannerContainer: {
    position: 'absolute',
    top: 0,
    left: 14,
    right: 14,
    zIndex: 999999,
    backgroundColor: 'rgba(22, 22, 34, 0.95)',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1.5,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 25,
  },
  contentRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconWrapper: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  textColumn: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  title: {
    color: darkColors.text,
    fontSize: 15,
    fontWeight: '700',
    flex: 1,
    marginRight: 6,
  },
  activePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(229, 57, 53, 0.15)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(229, 57, 53, 0.35)',
  },
  pulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.danger[500],
    marginRight: 4,
  },
  activePillText: {
    color: colors.danger[400],
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  body: {
    color: darkColors.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  closeBtn: {
    padding: 6,
    marginLeft: 6,
  },
  btnRow: {
    flexDirection: 'row',
    marginTop: 10,
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    backgroundColor: colors.danger[500],
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: 'center',
  },
  actionBtnText: {
    color: darkColors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  dismissBtn: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    paddingVertical: 9,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
  },
  dismissBtnText: {
    color: darkColors.textTertiary,
    fontSize: 12,
    fontWeight: '600',
  },
});
