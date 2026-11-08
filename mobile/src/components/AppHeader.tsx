import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Platform, StatusBar } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useSelector } from 'react-redux';
import { RootState } from '../store/store';
import { colors, darkColors, tints } from '../theme/tokens';

interface AppHeaderProps {
  title: string | React.ReactNode;
  subtitle?: string;
  navigation?: any;
  isInline?: boolean;
  onOpenDrawer?: () => void;
  onBackPress?: () => void;
  rightAction?: React.ReactNode;
}

export default function AppHeader({
  title,
  subtitle,
  navigation,
  isInline = false,
  onOpenDrawer,
  onBackPress,
  rightAction,
}: AppHeaderProps) {
  const insets = useSafeAreaInsets();
  const connectionStatus = useSelector((state: RootState) => state.sensor?.connectionStatus);

  const handleLeftPress = () => {
    if (onBackPress) {
      onBackPress();
    } else if (isInline && onOpenDrawer) {
      onOpenDrawer();
    } else if (navigation?.canGoBack && navigation.canGoBack()) {
      navigation.goBack();
    } else if (navigation?.navigate) {
      navigation.navigate('HomeTab');
    }
  };

  const isMenu = Boolean(isInline && onOpenDrawer);
  const showLeftBtn = Boolean(onBackPress) || isMenu || Boolean(navigation);

  return (
    <View
      style={[
        styles.topBar,
        {
          paddingTop:
            Platform.OS === 'android'
              ? (StatusBar.currentHeight || 24) + 8
              : Math.max(insets.top + 8, 20),
        },
      ]}
    >
      {showLeftBtn ? (
        <TouchableOpacity
          onPress={handleLeftPress}
          style={styles.actionBtn}
          accessibilityRole="button"
          accessibilityLabel={isMenu ? 'Open menu' : 'Back'}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons
            name={isMenu ? 'menu' : 'arrow-back'}
            size={isMenu ? 24 : 20}
            color={darkColors.text}
          />
        </TouchableOpacity>
      ) : (
        <View style={styles.actionBtnSpacer} />
      )}

      <View style={styles.centerContainer}>
        {typeof title === 'string' ? (
          <Text
            style={styles.title}
            numberOfLines={1}
            accessibilityRole="header"
            allowFontScaling={true}
            maxFontSizeMultiplier={1.5}
          >
            {title}
          </Text>
        ) : (
          title
        )}
        {subtitle ? (
          <Text
            style={styles.subtitle}
            numberOfLines={1}
            allowFontScaling={true}
            maxFontSizeMultiplier={1.5}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>

      {rightAction !== undefined ? (
        rightAction
      ) : (
        <TouchableOpacity
          onPress={() => navigation?.navigate?.('BleSensorDemo')}
          style={styles.actionBtn}
          accessibilityRole="button"
          accessibilityLabel="Bluetooth Sensor Status"
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons
            name={connectionStatus === 'connected' ? 'bluetooth' : 'bluetooth-outline'}
            size={22}
            color={
              connectionStatus === 'connected'
                ? colors.success[400]
                : connectionStatus === 'connecting'
                  ? colors.warning[400]
                  : darkColors.textTertiary
            }
          />
          <View
            style={[
              styles.bleDot,
              {
                backgroundColor:
                  connectionStatus === 'connected'
                    ? colors.success[500]
                    : connectionStatus === 'connecting'
                      ? colors.warning[500]
                      : darkColors.border,
              },
            ]}
          />
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: darkColors.surface,
    borderBottomWidth: 1,
    borderBottomColor: darkColors.border,
    zIndex: 10,
  },
  actionBtn: {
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
  actionBtnSpacer: {
    width: 40,
    height: 40,
  },
  centerContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: darkColors.text,
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 11,
    color: darkColors.textTertiary,
    marginTop: 2,
    fontWeight: '500',
  },
  bleDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    position: 'absolute',
    top: 6,
    right: 6,
  },
});
