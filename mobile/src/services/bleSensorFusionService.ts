import { Platform, PermissionsAndroid } from 'react-native';
import * as Location from 'expo-location';
import { store } from '../store/store';
import { setConnectionStatus, updateLatestReading } from '../store/slices/sensorSlice';
import { SensorReading, SensorFusionService } from './sensorFusionInterface';
import { classifyMotionSeverity } from '../config/motionSeverityConfig';

let BleManagerClass: any = null;
try {
  BleManagerClass = require('react-native-ble-plx').BleManager;
} catch (e) {
}

const SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const CHARACTERISTIC_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
const DEVICE_NAME = 'ResQDrive-Sensor';

export class BleSensorFusionService implements SensorFusionService {
  private manager: any = null;
  private connectedDevice: any = null;
  private notificationSubscription: any = null;
  private callbacks: ((reading: SensorReading) => void)[] = [];
  
  // Speed drop tracking
  private speedBuffer: number[] = [];
  private lastGpsSpeedDrop = 0;

  // Phone GPS Fallback when BLE GPS fix is lost
  private phoneLocationSubscription: Location.LocationSubscription | null = null;
  private latestPhoneSpeedKmh = 0;

  // Reconnection state
  private isScanningOrConnecting = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 2;
  private reconnectTimer: any = null;
  private scanTimeout: any = null;

constructor() {
    if (BleManagerClass) {
      try {
        this.manager = new BleManagerClass();
      } catch (err: any) {
        this.manager = null;
      }
    }
  }

  onSensorEvent(callback: (reading: SensorReading) => void): (() => void) {
    if (!this.callbacks.includes(callback)) {
      this.callbacks.push(callback);
    }
    return () => {
      this.callbacks = this.callbacks.filter(cb => cb !== callback);
    };
  }

  private async requestBlePermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;

    try {
      const apiLevel = typeof Platform.Version === 'number'
        ? Platform.Version
        : parseInt(String(Platform.Version), 10);

      if (apiLevel >= 31) {
        const result = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        ]);

        const granted =
          result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] === PermissionsAndroid.RESULTS.GRANTED &&
          result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] === PermissionsAndroid.RESULTS.GRANTED;

        if (!granted) {
          console.warn('[BLE] Android 12+ Bluetooth permissions denied:', result);
        }
        return granted;
      } else {
        const result = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        );
        const granted = result === PermissionsAndroid.RESULTS.GRANTED;
        if (!granted) {
          console.warn('[BLE] Location permission denied for BLE scanning:', result);
        }
        return granted;
      }
    } catch (err) {
      console.warn('[BLE] Error requesting Bluetooth permissions:', err);
      return false;
    }
  }

  /**
   * Starts BLE scanning and connects automatically
   */
  start(): void {
    if (this.isScanningOrConnecting || this.connectedDevice) return;
    this.isScanningOrConnecting = true;
    this.reconnectAttempts = 0;

    store.dispatch(setConnectionStatus('connecting'));
    if (!this.manager) {
      console.warn('[BLE] BleManager native module unavailable (requires dev/release APK, not Expo Go).');
      this.handleConnectionFailure();
      return;
    }

    // Start background phone location watcher to act as backup speed source if BLE GPS loses lock
    Location.requestForegroundPermissionsAsync().then(({ status }) => {
      if (status === 'granted') {
        Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 1000,
            distanceInterval: 1,
          },
          location => {
            this.latestPhoneSpeedKmh = Math.max(0, (location.coords.speed || 0) * 3.6);
          }
        ).then(sub => {
          this.phoneLocationSubscription = sub;
        });
      }
    }).catch(err => {});

    this.requestBlePermissions().then(async (hasPerms) => {
      if (!this.isScanningOrConnecting) return;
      if (!hasPerms) {
        this.isScanningOrConnecting = false;
        store.dispatch(setConnectionStatus('unavailable'));
        return;
      }

      try {
        const bleState = await this.manager.state();
        if (bleState !== 'PoweredOn') {
          console.warn('[BLE] Bluetooth adapter is not PoweredOn. Current state:', bleState);
        }
      } catch (e) {}

      this.scanAndConnect();
    });
  }

  /**
   * Stop monitoring, unsubscribe, and disconnect device cleanly
   */
  stop(): void {
    this.isScanningOrConnecting = false;
    this.clearTimers();
    if (this.manager) {
      this.manager.stopDeviceScan();
    }

    if (this.phoneLocationSubscription) {
      this.phoneLocationSubscription.remove();
      this.phoneLocationSubscription = null;
    }
    this.latestPhoneSpeedKmh = 0;

    if (this.notificationSubscription) {
      this.notificationSubscription.remove();
      this.notificationSubscription = null;
    }

    if (this.connectedDevice) {
      this.connectedDevice.cancelConnection()
        .catch((err: any) => {});
      this.connectedDevice = null;
    }

    store.dispatch(setConnectionStatus('disconnected'));
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.scanTimeout) {
      clearTimeout(this.scanTimeout);
      this.scanTimeout = null;
    }
  }

  private scanAndConnect() {
    this.clearTimers();

    // Safety 5s timeout: if hardware isn't broadcasting, stop scan and trigger fallback
    this.scanTimeout = setTimeout(() => {
      if (this.manager) {
        try { this.manager.stopDeviceScan(); } catch (e) {}
      }
      console.warn('[BLE] Scan timed out without finding', DEVICE_NAME);
      this.handleConnectionFailure();
    }, 5000);

    this.manager.startDeviceScan(
      [SERVICE_UUID], 
      { allowDuplicates: false }, 
      async (error: any, device: any) => {
        if (this.scanTimeout) {
          clearTimeout(this.scanTimeout);
          this.scanTimeout = null;
        }
        if (error) {
          console.warn('[BLE] Scan error:', error?.message || error);
          this.handleConnectionFailure();
          return;
        }

        if (device) {
          // Primary match is service UUID, secondary/tie-breaker is device name
          const isNameMatch = device.name === DEVICE_NAME;
          console.log('[BLE] Found device:', device.name || device.id, 'nameMatch:', isNameMatch);
          
          this.manager.stopDeviceScan();
          this.connectToDevice(device);
        }
      }
    );
  }

  private async connectToDevice(device: any) {
    try {
      const connected = await device.connect();
      this.connectedDevice = connected;
      
      await connected.discoverAllServicesAndCharacteristics();

      if (Platform.OS === 'android') {
        try {
          await connected.requestMTU(256);
        } catch (mtuErr: any) {
        }
      }
      
      this.subscribeToNotifications(connected);

      // Successfully connected: reset attempts and set Redux state
      this.reconnectAttempts = 0;
      store.dispatch(setConnectionStatus('connected'));
      console.log('[BLE] Connected to', device.name || device.id);

      // Listen for unexpected device disconnects
      device.onDisconnected((err: any, disconnectedDevice: any) => {
        console.warn('[BLE] Device disconnected:', err?.message || 'unknown');
        this.handleDisconnect();
      });

    } catch (err: any) {
      console.warn('[BLE] Connection failed:', err?.message || err);
      this.handleConnectionFailure();
    }
  }

  private subscribeToNotifications(device: any) {
    this.notificationSubscription = device.monitorCharacteristicForService(
      SERVICE_UUID,
      CHARACTERISTIC_UUID,
      (error: any, characteristic: any) => {
        if (error) {
          return;
        }
        if (characteristic?.value) {
          this.parseAndBroadcast(characteristic.value);
        }
      }
    );
  }

  private parseAndBroadcast(base64Value: string) {
    try {
      // Decode Base64 payload
      const jsonString = base64ToString(base64Value);
      const payload = JSON.parse(jsonString);

      const { accelX, accelY, accelZ, gyroX, gyroY, gyroZ, speedKmh, gpsFix } = payload;

      // 1. Collapse 3-axis accelerometer values into a single scalar magnitude (g-forces)
      const accelG = Math.sqrt(accelX * accelX + accelY * accelY + accelZ * accelZ);

      // 2. Collapse 3-axis gyroscope values into rotation magnitude (degrees per second)
      const gyroDegPerSec = Math.sqrt(gyroX * gyroX + gyroY * gyroY + gyroZ * gyroZ);

      // 3. Compute GPS Speed Drop over a 5-reading rolling buffer
      let gpsSpeedDropKmh = this.lastGpsSpeedDrop;
      
      // Fallback: If hardware Neo-6M GPS has no satellite fix (e.g. indoors/at home),
      // use the phone's native A-GPS speed to calculate the speed drop.
      const activeSpeed = gpsFix ? speedKmh : this.latestPhoneSpeedKmh;

      this.speedBuffer.push(activeSpeed);
      if (this.speedBuffer.length > 5) {
        this.speedBuffer.shift();
      }
      const maxSpeed = Math.max(...this.speedBuffer);
      gpsSpeedDropKmh = Math.max(0, maxSpeed - activeSpeed);
      this.lastGpsSpeedDrop = gpsSpeedDropKmh;

      const motionSeverity = classifyMotionSeverity(accelG, gyroDegPerSec);

      const reading: SensorReading = {
        accelG,
        gyroDegPerSec,
        gpsSpeedDropKmh,
        speedKmh: activeSpeed,
        motionSeverity,
        timestamp: Date.now(), // Wall clock timestamp from phone
      };

      // Update Redux state and notify callbacks
      store.dispatch(updateLatestReading(reading));
      this.callbacks.forEach(cb => cb(reading));
    } catch (e: any) {
    }
  }

  private handleDisconnect() {
    this.connectedDevice = null;
    if (this.notificationSubscription) {
      this.notificationSubscription.remove();
      this.notificationSubscription = null;
    }
    this.handleConnectionFailure();
  }

  private handleConnectionFailure() {
    this.clearTimers();
    if (this.manager) {
      try { this.manager.stopDeviceScan(); } catch (e) {}
    } else {
      this.isScanningOrConnecting = false;
      store.dispatch(setConnectionStatus('unavailable'));
      return;
    }

    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      store.dispatch(setConnectionStatus('connecting'));
      
      this.reconnectTimer = setTimeout(() => {
        this.scanAndConnect();
      }, 2000);
    } else {
      // Retries exhausted: fail gracefully and surface "unavailable" status for phone fallback
      this.isScanningOrConnecting = false;
      store.dispatch(setConnectionStatus('unavailable'));
    }
  }
}

function base64ToString(base64: string): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) {
    lookup[chars.charCodeAt(i)] = i;
  }

  let bufferLength = base64.length * 0.75;
  if (base64[base64.length - 1] === '=') {
    bufferLength--;
    if (base64[base64.length - 2] === '=') {
      bufferLength--;
    }
  }

  let str = '';
  for (let i = 0; i < base64.length; i += 4) {
    const base64code1 = lookup[base64.charCodeAt(i)];
    const base64code2 = lookup[base64.charCodeAt(i + 1)];
    const base64code3 = lookup[base64.charCodeAt(i + 2)];
    const base64code4 = lookup[base64.charCodeAt(i + 3)];

    const b1 = (base64code1 << 2) | (base64code2 >> 4);
    str += String.fromCharCode(b1);
    
    if (str.length < bufferLength) {
      const b2 = ((base64code2 & 15) << 4) | (base64code3 >> 2);
      str += String.fromCharCode(b2);
    }
    if (str.length < bufferLength) {
      const b3 = ((base64code3 & 3) << 6) | (base64code4 & 63);
      str += String.fromCharCode(b3);
    }
  }

  return str;
}

export const bleSensorFusionService = new BleSensorFusionService();
