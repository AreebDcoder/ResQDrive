// ═══════════════════════════════════════════════════════════════
// ResQDrive v2 — PROFILE SCREEN (Modernized UI & Photo Upload)
// ═══════════════════════════════════════════════════════════════
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useDispatch, useSelector } from 'react-redux';
import * as ImagePicker from 'expo-image-picker';
import { getItemAsync, deleteItemAsync } from '../utils/secureStorage';
import { RootState } from '../store/store';
import { updateUserProfile, logoutAction } from '../store/slices/authSlice';
import { useUpdateProfileMutation, useChangePasswordMutation } from '../store/api/authApi';
import { updateProfileSchema, changePasswordSchema, UpdateProfileInput, ChangePasswordInput } from '../schemas/validation';
import { FCMService } from '../services/fcmService';
import api from '../api/axios';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, FormInput, Input } from '../components/ui';
import { colors, darkColors, tints, spacing, radius, typography } from '../theme/tokens';
import { getSafeDeviceLocation, getAddressFromCoords } from '../utils/location';

export default function ProfileScreen({ navigation }: any) {
  const dispatch = useDispatch();
  const insets = useSafeAreaInsets();
  const { user } = useSelector((state: RootState) => state.auth);

  // Mutations
  const [updateProfile] = useUpdateProfileMutation();
  const [changePassword] = useChangePasswordMutation();

  // Screen State
  const [isEditing, setIsEditing] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [profileMessage, setProfileMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [pwMessage, setPwMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isPwLoading, setIsPwLoading] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [gpsSuccess, setGpsSuccess] = useState(false);

  // Profile Picture Upload State & Modal
  const [isUploadingPic, setIsUploadingPic] = useState(false);
  const [showPhotoModal, setShowPhotoModal] = useState(false);

  // Profile Form
  const {
    control: profileControl,
    handleSubmit: handleProfileSubmit,
    setValue: setProfileValue,
    formState: { errors: profileErrors },
  } = useForm<UpdateProfileInput>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: {
      fullName: user?.fullName || '',
      phoneNumber: user?.phoneNumber || '',
      cnicNumber: user?.driverDetails?.cnicNumber || '',
      drivingLicenseNumber: user?.driverDetails?.drivingLicenseNumber || '',
      workshopName: user?.mechanicDetails?.workshopName || '',
      workshopAddress: user?.mechanicDetails?.workshopAddress || '',
      specialization: user?.mechanicDetails?.specialization || '',
      workshopLatitude: user?.mechanicDetails?.latitude,
      workshopLongitude: user?.mechanicDetails?.longitude,
    },
  });

  const handleUseCurrentLocation = async () => {
    setIsLocating(true);
    setProfileMessage(null);
    try {
      const loc = await getSafeDeviceLocation();
      if (loc && loc.latitude && loc.longitude) {
        setProfileValue('workshopLatitude', loc.latitude);
        setProfileValue('workshopLongitude', loc.longitude);
        const address = await getAddressFromCoords(loc.latitude, loc.longitude);
        if (address) {
          setProfileValue('workshopAddress', address);
        }
        setGpsSuccess(true);
        setTimeout(() => setGpsSuccess(false), 4000);
      } else {
        setProfileMessage({ type: 'error', text: 'Could not retrieve device GPS location.' });
      }
    } catch (err) {
      setProfileMessage({ type: 'error', text: 'Failed to retrieve GPS location.' });
    } finally {
      setIsLocating(false);
    }
  };

  // Change Password Form
  const {
    control: pwControl,
    handleSubmit: handlePwSubmit,
    reset: resetPwForm,
    formState: { errors: pwErrors },
  } = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmNewPassword: '',
    },
  });

  const onUpdateProfile = async (data: UpdateProfileInput) => {
    setIsLoading(true);
    setProfileMessage(null);
    try {
      let cleanedPhone = data.phoneNumber.trim().replace(/[\s\-]/g, '');
      if (cleanedPhone.startsWith('03')) {
        cleanedPhone = '+92' + cleanedPhone.slice(1);
      }
      const payload = { ...data, phoneNumber: cleanedPhone };
      const result = (await updateProfile(payload).unwrap()) as any;
      dispatch(updateUserProfile(result));
      setProfileMessage({ type: 'success', text: 'Profile updated successfully!' });
      setIsEditing(false);
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: err.data?.message || 'Failed to update profile.' });
    } finally {
      setIsLoading(false);
    }
  };

  const onChangePassword = async (data: ChangePasswordInput) => {
    setIsPwLoading(true);
    setPwMessage(null);
    try {
      await changePassword({
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
      }).unwrap();
      setPwMessage({ type: 'success', text: 'Password changed successfully! Logging out...' });
      resetPwForm();
      setTimeout(async () => {
        await handleLogout();
      }, 2000);
    } catch (err: any) {
      setPwMessage({ type: 'error', text: err.data?.message || 'Incorrect current password.' });
    } finally {
      setIsPwLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await FCMService.unregisterDeviceWithBackend();
      const token = await getItemAsync('refreshToken');
      if (token) {
        await api.post('/auth/logout', { refreshToken: token });
      }
    } catch (err) {
    } finally {
      await deleteItemAsync('accessToken');
      await deleteItemAsync('refreshToken');
      await deleteItemAsync('userProfile');
      dispatch(logoutAction());
    }
  };

  /**
   * Real Profile Picture Upload via Camera or Photo Gallery
   */
  const handlePickImage = async (source: 'camera' | 'gallery') => {
    setShowPhotoModal(false);
    setProfileMessage(null);
    try {
      let result;
      if (source === 'camera') {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== 'granted') {
          setProfileMessage({ type: 'error', text: 'Camera permission is required to take photos.' });
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.8,
        });
      } else {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') {
          setProfileMessage({ type: 'error', text: 'Gallery permission is required to select photos.' });
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.8,
        });
      }

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      const pickedAsset = result.assets[0];
      setIsUploadingPic(true);

      const uri = pickedAsset.uri;
      const filename = uri.split('/').pop() || 'profile.jpg';
      const match = /\.(\w+)$/.exec(filename);
      const type = match ? `image/${match[1]}` : 'image/jpeg';

      const formData = new FormData();
      formData.append('file', {
        uri,
        name: filename,
        type,
      } as any);

      try {
        const uploadRes = await api.post('/users/me/profile-picture', formData, {
          headers: {
            'Content-Type': 'multipart/form-data',
          },
        });
        if (uploadRes?.data) {
          dispatch(updateUserProfile(uploadRes.data));
          setProfileMessage({ type: 'success', text: 'Profile picture updated successfully!' });
        }
      } catch (uploadErr) {
        // Fallback: If upload endpoint fails, update profile with URI directly
        const fallbackRes = (await updateProfile({ profilePictureUrl: uri }).unwrap()) as any;
        dispatch(updateUserProfile(fallbackRes));
        setProfileMessage({ type: 'success', text: 'Profile picture updated!' });
      }
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: err.message || 'Failed to update profile picture.' });
    } finally {
      setIsUploadingPic(false);
    }
  };

  if (!user) return null;

  return (
    <View style={styles.screenWrapper}>
      {/* ── Fixed Screen Header (Safe from phone top overlap) ── */}
      <View
        style={[
          styles.screenHeader,
          {
            paddingTop:
              Platform.OS === 'android'
                ? (StatusBar.currentHeight || 24) + 8
                : Math.max(insets.top + 8, 20),
          },
        ]}
      >
        {navigation?.canGoBack && navigation.canGoBack() && (
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backBtn}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="arrow-back" size={20} color={darkColors.text} />
          </TouchableOpacity>
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.screenHeaderTitle}>My Profile</Text>
          <Text style={styles.screenHeaderSub}>Account settings & personal info</Text>
        </View>
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: spacing['4xl'] }]}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Profile Avatar & Identity Card ── */}
        <View style={styles.profileHeaderCard}>
          <TouchableOpacity
            onPress={() => setShowPhotoModal(true)}
            style={styles.avatarWrap}
            accessibilityRole="button"
            accessibilityLabel="Change profile picture"
            activeOpacity={0.85}
          >
            <View style={styles.avatarRing}>
              {user.profilePictureUrl ? (
                <Image source={{ uri: user.profilePictureUrl }} style={styles.avatar} />
              ) : (
                <View style={styles.avatarPlaceholder}>
                  <Text style={styles.avatarInitials}>
                    {user.fullName
                      ? user.fullName
                          .split(' ')
                          .map((n: string) => n[0])
                          .slice(0, 2)
                          .join('')
                          .toUpperCase()
                      : 'U'}
                  </Text>
                </View>
              )}

              {/* Uploading Spinner Overlay */}
              {isUploadingPic && (
                <View style={styles.uploadingOverlay}>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                </View>
              )}
            </View>

            {/* Camera Edit Badge */}
            <View style={styles.editBadge}>
              <Ionicons name="camera" size={15} color="#FFFFFF" />
            </View>
          </TouchableOpacity>

          <Text style={styles.profileName} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            {user.fullName}
          </Text>
          <Text style={styles.profileEmail} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            {user.email}
          </Text>

          <View style={styles.badgeRow}>
            <View
              style={[
                styles.roleBadge,
                {
                  backgroundColor:
                    user.role === 'DRIVER'
                      ? 'rgba(229, 57, 53, 0.15)'
                      : user.role === 'MECHANIC'
                        ? 'rgba(33, 150, 243, 0.15)'
                        : 'rgba(156, 39, 176, 0.15)',
                },
              ]}
            >
              <Ionicons
                name={
                  user.role === 'DRIVER'
                    ? 'car-outline'
                    : user.role === 'MECHANIC'
                      ? 'construct-outline'
                      : 'shield-outline'
                }
                size={14}
                color={
                  user.role === 'DRIVER'
                    ? colors.danger[500]
                    : user.role === 'MECHANIC'
                      ? colors.info[500]
                      : '#BA68C8'
                }
                style={{ marginRight: 5 }}
              />
              <Text
                style={[
                  styles.roleBadgeText,
                  {
                    color:
                      user.role === 'DRIVER'
                        ? colors.danger[500]
                        : user.role === 'MECHANIC'
                          ? colors.info[500]
                          : '#BA68C8',
                  },
                ]}
                allowFontScaling={true}
                maxFontSizeMultiplier={1.5}
              >
                {user.role}
              </Text>
            </View>

            {user.role === 'MECHANIC' && (
              <View
                style={[
                  styles.verifiedBadge,
                  {
                    backgroundColor: user.mechanicDetails?.isWorkshopVerified
                      ? 'rgba(0, 230, 118, 0.15)'
                      : 'rgba(255, 179, 0, 0.15)',
                  },
                ]}
              >
                <Ionicons
                  name={user.mechanicDetails?.isWorkshopVerified ? 'checkmark-circle' : 'time-outline'}
                  size={14}
                  color={user.mechanicDetails?.isWorkshopVerified ? colors.success[500] : colors.warning[500]}
                  style={{ marginRight: 4 }}
                />
                <Text
                  style={[
                    styles.verifiedBadgeText,
                    {
                      color: user.mechanicDetails?.isWorkshopVerified
                        ? colors.success[500]
                        : colors.warning[500],
                    },
                  ]}
                >
                  {user.mechanicDetails?.isWorkshopVerified ? 'Verified Workshop' : 'Pending Approval'}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* ── Profile Message Banner ── */}
        {profileMessage && (
          <View
            style={[
              styles.alertBanner,
              profileMessage.type === 'success' ? styles.alertSuccess : styles.alertError,
            ]}
          >
            <Ionicons
              name={profileMessage.type === 'success' ? 'checkmark-circle' : 'alert-circle'}
              size={18}
              color={profileMessage.type === 'success' ? colors.success[400] : colors.danger[400]}
              style={{ marginRight: 8 }}
            />
            <Text
              style={[
                styles.alertText,
                { color: profileMessage.type === 'success' ? colors.success[400] : colors.danger[400] },
              ]}
              allowFontScaling={true}
              maxFontSizeMultiplier={1.5}
            >
              {profileMessage.text}
            </Text>
          </View>
        )}

        {/* ── Account Details Card ── */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="person-outline" size={20} color={colors.danger[500]} style={{ marginRight: 8 }} />
              <Text style={styles.cardTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                Account Details
              </Text>
            </View>
            <TouchableOpacity
              style={[
                styles.editToggleBtn,
                isEditing && styles.editToggleBtnActive,
              ]}
              onPress={() => {
                setIsEditing(!isEditing);
                setProfileMessage(null);
              }}
              accessibilityRole="button"
              accessibilityLabel={isEditing ? 'Cancel profile editing' : 'Edit profile details'}
              activeOpacity={0.7}
            >
              <Ionicons
                name={isEditing ? 'close' : 'pencil'}
                size={13}
                color={isEditing ? darkColors.textSecondary : colors.danger[400]}
                style={{ marginRight: 4 }}
              />
              <Text
                style={[
                  styles.editToggleBtnText,
                  isEditing && styles.editToggleBtnTextActive,
                ]}
                allowFontScaling={true}
                maxFontSizeMultiplier={1.5}
              >
                {isEditing ? 'Cancel' : 'Edit'}
              </Text>
            </TouchableOpacity>
          </View>

          <Input
            label="Email Address (Read-only)"
            value={user.email}
            onChangeText={() => {}}
            editable={false}
            leftIcon="mail-outline"
          />

          <FormInput
            name="fullName"
            control={profileControl}
            label="Full Name"
            editable={isEditing}
            leftIcon="person-outline"
          />

          <FormInput
            name="phoneNumber"
            control={profileControl}
            label="Phone Number"
            editable={isEditing}
            leftIcon="call-outline"
            keyboardType="phone-pad"
          />

          {/* Dynamic Driver Fields */}
          {user.role === 'DRIVER' && (
            <View>
              <FormInput
                name="cnicNumber"
                control={profileControl}
                label="CNIC Number"
                editable={isEditing}
                placeholder="42101-XXXXXXX-X"
              />

              <FormInput
                name="drivingLicenseNumber"
                control={profileControl}
                label="Driving License Number"
                editable={isEditing}
                placeholder="DL-XXXXXXX"
              />
            </View>
          )}

          {/* Dynamic Mechanic Fields */}
          {user.role === 'MECHANIC' && (
            <View>
              <FormInput
                name="workshopName"
                control={profileControl}
                label="Workshop Name"
                editable={isEditing}
                placeholder="Quick Fix Garage"
              />

              <FormInput
                name="workshopAddress"
                control={profileControl}
                label="Workshop Address"
                editable={isEditing}
                placeholder="Plot 45, Industrial Zone"
              />

              {isEditing && (
                <View style={styles.gpsBtnRow}>
                  <TouchableOpacity
                    style={[styles.gpsButton, gpsSuccess && styles.gpsButtonSuccess]}
                    onPress={handleUseCurrentLocation}
                    disabled={isLocating}
                    activeOpacity={0.8}
                  >
                    <Ionicons
                      name={gpsSuccess ? 'checkmark-circle' : 'location-sharp'}
                      size={16}
                      color={gpsSuccess ? colors.success[400] : colors.danger[400]}
                      style={{ marginRight: 6 }}
                    />
                    <Text style={[styles.gpsButtonText, gpsSuccess && styles.gpsButtonTextSuccess]}>
                      {isLocating
                        ? 'Detecting GPS...'
                        : gpsSuccess
                          ? 'GPS Coordinates Locked ✓'
                          : '📍 Use Current Workshop GPS'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              <FormInput
                name="specialization"
                control={profileControl}
                label="Specialization"
                editable={isEditing}
                placeholder="Engine, Electrical, Brake Repair"
              />
            </View>
          )}

          {isEditing && (
            <View style={{ marginTop: spacing.md }}>
              <Button
                label="Save Changes"
                variant="danger"
                size="lg"
                onPress={handleProfileSubmit(onUpdateProfile)}
                loading={isLoading}
                fullWidth
                icon="save-outline"
                accessibilityHint="Save profile changes"
              />
            </View>
          )}
        </View>

        {/* ── Security & Password Card ── */}
        <View style={styles.card}>
          <TouchableOpacity
            style={styles.cardHeader}
            onPress={() => {
              setIsChangingPassword(!isChangingPassword);
              setPwMessage(null);
            }}
            accessibilityRole="button"
          >
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="lock-closed-outline" size={20} color={colors.danger[500]} style={{ marginRight: 8 }} />
              <Text style={styles.cardTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                Security & Password
              </Text>
            </View>
            <Ionicons
              name={isChangingPassword ? 'chevron-up-outline' : 'chevron-down-outline'}
              size={20}
              color={darkColors.textTertiary}
            />
          </TouchableOpacity>

          {isChangingPassword && (
            <View style={styles.pwContainer}>
              {pwMessage && (
                <View
                  style={[
                    styles.alertBanner,
                    pwMessage.type === 'success' ? styles.alertSuccess : styles.alertError,
                  ]}
                >
                  <Ionicons
                    name={pwMessage.type === 'success' ? 'checkmark-circle' : 'alert-circle'}
                    size={18}
                    color={pwMessage.type === 'success' ? colors.success[400] : colors.danger[400]}
                    style={{ marginRight: 8 }}
                  />
                  <Text
                    style={[
                      styles.alertText,
                      { color: pwMessage.type === 'success' ? colors.success[400] : colors.danger[400] },
                    ]}
                    allowFontScaling={true}
                    maxFontSizeMultiplier={1.5}
                  >
                    {pwMessage.text}
                  </Text>
                </View>
              )}

              <FormInput
                name="currentPassword"
                control={pwControl}
                label="Current Password"
                placeholder="Enter current password"
                secureTextEntry
                autoCapitalize="none"
                leftIcon="lock-closed-outline"
              />

              <FormInput
                name="newPassword"
                control={pwControl}
                label="New Password"
                placeholder="At least 8 chars, 1 num, 1 spec"
                secureTextEntry
                autoCapitalize="none"
                leftIcon="lock-closed-outline"
              />

              <FormInput
                name="confirmNewPassword"
                control={pwControl}
                label="Confirm New Password"
                placeholder="Confirm new password"
                secureTextEntry
                autoCapitalize="none"
                leftIcon="lock-closed-outline"
              />

              <View style={{ marginTop: spacing.md }}>
                <Button
                  label="Update Password"
                  variant="secondary"
                  size="lg"
                  onPress={handlePwSubmit(onChangePassword)}
                  loading={isPwLoading}
                  fullWidth
                  icon="refresh-outline"
                  accessibilityHint="Submit password change form"
                />
              </View>
            </View>
          )}
        </View>
      </ScrollView>

      {/* ── Profile Picture Source Picker Modal ── */}
      <Modal
        visible={showPhotoModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowPhotoModal(false)}
      >
        <TouchableWithoutFeedback onPress={() => setShowPhotoModal(false)}>
          <View style={styles.modalBackdrop}>
            <TouchableWithoutFeedback>
              <View style={styles.modalSheet}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>Change Profile Picture</Text>
                  <Text style={styles.modalSub}>Select where you would like to take your photo from</Text>
                </View>

                <TouchableOpacity
                  style={styles.modalActionBtn}
                  onPress={() => handlePickImage('camera')}
                  accessibilityRole="button"
                >
                  <View style={styles.modalActionIconWrap}>
                    <Ionicons name="camera-outline" size={24} color={colors.danger[500]} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.modalActionText}>Take Photo</Text>
                    <Text style={styles.modalActionSub}>Use phone camera</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={darkColors.textTertiary} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.modalActionBtn}
                  onPress={() => handlePickImage('gallery')}
                  accessibilityRole="button"
                >
                  <View style={styles.modalActionIconWrap}>
                    <Ionicons name="images-outline" size={24} color={colors.info[500]} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.modalActionText}>Choose from Gallery</Text>
                    <Text style={styles.modalActionSub}>Select from device photo library</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={darkColors.textTertiary} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.modalCancelBtn}
                  onPress={() => setShowPhotoModal(false)}
                  accessibilityRole="button"
                >
                  <Text style={styles.modalCancelText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screenWrapper: {
    flex: 1,
    backgroundColor: darkColors.background,
  },
  screenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    backgroundColor: darkColors.surface,
    borderBottomWidth: 1,
    borderBottomColor: darkColors.border,
    zIndex: 10,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: tints.glassCard,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  screenHeaderTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: darkColors.text,
  },
  screenHeaderSub: {
    fontSize: 12,
    color: darkColors.textSecondary,
    marginTop: 2,
  },
  container: {
    flex: 1,
    backgroundColor: darkColors.background,
  },
  scrollContent: {
    paddingTop: spacing.md,
  },
  profileHeaderCard: {
    backgroundColor: tints.glassCard,
    borderRadius: radius.xl,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.lg,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 4,
  },
  avatarWrap: {
    position: 'relative',
    marginBottom: spacing.md,
  },
  avatarRing: {
    width: 104,
    height: 104,
    borderRadius: 52,
    padding: 3,
    backgroundColor: tints.glassCard,
    borderWidth: 2,
    borderColor: colors.danger[500],
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatar: {
    width: 94,
    height: 94,
    borderRadius: 47,
  },
  avatarPlaceholder: {
    width: 94,
    height: 94,
    borderRadius: 47,
    backgroundColor: tints.dangerSubtle,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: {
    fontSize: 32,
    fontWeight: '800',
    color: colors.danger[500],
  },
  uploadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 52,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  editBadge: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    backgroundColor: colors.danger[500],
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: darkColors.background,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 4,
  },
  profileName: {
    fontSize: 22,
    fontWeight: '800',
    color: darkColors.text,
    textAlign: 'center',
    marginBottom: 2,
  },
  profileEmail: {
    fontSize: 13,
    color: darkColors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  roleBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    borderRadius: radius.full,
  },
  roleBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    borderRadius: radius.full,
  },
  verifiedBadgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  alertSuccess: {
    backgroundColor: 'rgba(0, 230, 118, 0.12)',
    borderColor: 'rgba(0, 230, 118, 0.35)',
  },
  alertError: {
    backgroundColor: 'rgba(229, 57, 53, 0.12)',
    borderColor: 'rgba(229, 57, 53, 0.35)',
  },
  alertText: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  card: {
    backgroundColor: tints.glassCard,
    borderRadius: radius.xl,
    padding: spacing.lg,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.lg,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 3,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: darkColors.text,
  },
  pwContainer: {
    marginTop: spacing.sm,
  },
  editToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
  },
  editToggleBtnActive: {
    backgroundColor: 'rgba(107, 114, 128, 0.2)',
    borderColor: 'rgba(107, 114, 128, 0.4)',
  },
  editToggleBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.danger[400],
  },
  editToggleBtnTextActive: {
    color: darkColors.textSecondary,
  },
  gpsBtnRow: {
    marginVertical: spacing.sm,
  },
  gpsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: tints.dangerSubtle,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    alignSelf: 'flex-start',
  },
  gpsButtonSuccess: {
    backgroundColor: 'rgba(0, 230, 118, 0.15)',
  },
  gpsButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.danger[400],
  },
  gpsButtonTextSuccess: {
    color: colors.success[400],
  },
  // Modal Sheet Styles
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: darkColors.surface,
    borderTopLeftRadius: radius['2xl'],
    borderTopRightRadius: radius['2xl'],
    padding: spacing.xl,
    paddingBottom: Platform.OS === 'android' ? spacing.xl : spacing['3xl'],
    borderTopWidth: 1,
    borderColor: tints.whiteBorder,
  },
  modalHeader: {
    marginBottom: spacing.lg,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: darkColors.text,
  },
  modalSub: {
    fontSize: 13,
    color: darkColors.textSecondary,
    marginTop: 4,
  },
  modalActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: tints.glassCard,
    padding: spacing.md,
    borderRadius: radius.lg,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  modalActionIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: tints.whiteSubtle,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
  },
  modalActionText: {
    fontSize: 15,
    fontWeight: '700',
    color: darkColors.text,
  },
  modalActionSub: {
    fontSize: 12,
    color: darkColors.textSecondary,
    marginTop: 2,
  },
  modalCancelBtn: {
    alignItems: 'center',
    paddingVertical: spacing.md,
    marginTop: spacing.xs,
  },
  modalCancelText: {
    fontSize: 15,
    fontWeight: '700',
    color: darkColors.textSecondary,
  },
});