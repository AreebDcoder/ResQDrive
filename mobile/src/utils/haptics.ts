/**
 * haptics.ts — Centralized haptic feedback presets.
 *
 * Wraps expo-haptics with semantic presets so screens don't need to
 * import ImpactFeedbackStyle enum directly.
 *
 * Usage:
 *   import { hapticLight, hapticHeavy } from '../utils/haptics';
 *   hapticLight();   // on each countdown tick
 *   hapticHeavy();   // on SOS press
 */

import { Platform, Vibration } from 'react-native';

let Haptics: any = null;
try {
  Haptics = require('expo-haptics');
} catch {
  // Graceful fallback to React Native Vibration
}

/** Light impact — for countdown ticks, row selection, small toggles */
export function hapticLight() {
  try {
    if (Haptics?.ImpactFeedbackStyle?.Light) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate(10);
    }
  } catch {}
}

/** Medium impact — for switches, tab changes, moderate actions */
export function hapticMedium() {
  try {
    if (Haptics?.ImpactFeedbackStyle?.Medium) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate(25);
    }
  } catch {}
}

/** Heavy impact — for SOS press, emergency trigger, destructive actions */
export function hapticHeavy() {
  try {
    if (Haptics?.ImpactFeedbackStyle?.Heavy) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate(50);
    }
  } catch {}
}

/** Success notification — for dispatch complete, save success */
export function hapticSuccess() {
  try {
    if (Haptics?.NotificationFeedbackType?.Success) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate([0, 20, 50, 20]);
    }
  } catch {}
}

/** Warning notification — for partial dispatch, error states */
export function hapticWarning() {
  try {
    if (Haptics?.NotificationFeedbackType?.Warning) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate([0, 30, 70, 30]);
    }
  } catch {}
}

/** Error notification — for dispatch failure, critical errors */
export function hapticError() {
  try {
    if (Haptics?.NotificationFeedbackType?.Error) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    } else if (Platform.OS === 'android') {
      Vibration.vibrate([0, 50, 50, 50]);
    }
  } catch {}
}
