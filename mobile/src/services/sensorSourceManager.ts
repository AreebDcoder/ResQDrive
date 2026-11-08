import { store } from '../store/store';
import { setActiveSource, setConnectionStatus } from '../store/slices/sensorSlice';
import { SensorReading, SensorFusionService } from './sensorFusionInterface';
import { bleSensorFusionService } from './bleSensorFusionService';
import { phoneSensorFallbackService } from './phoneSensorFallbackService';

let BleManagerClass: any = null;
try {
  BleManagerClass = require('react-native-ble-plx').BleManager;
} catch (e) {
}

export class SensorSourceManager implements SensorFusionService {
  private callbacks: ((reading: SensorReading) => void)[] = [];
  private currentActiveService: SensorFusionService | null = null;
  private activeServiceUnsubscribe: (() => void) | null = null;
  private storeUnsubscribe: (() => void) | null = null;

  // Background retry scan state
  private backgroundScanInterval: any = null;

  /**
   * Internal single listener dispatch that protects against duplicate callback registration.
   */
  private handleReading = (reading: SensorReading) => {
    for (const cb of this.callbacks) {
      try {
        cb(reading);
      } catch (err) {
        console.warn('[SensorSourceManager] Error in sensor event callback:', err);
      }
    }
  };

  /**
   * Register a subscriber callback. Returns an unsubscribe function.
   * Subscriber callbacks are managed centrally here and NOT leaked into underlying hardware services.
   */
  onSensorEvent(callback: (reading: SensorReading) => void): (() => void) {
    if (!this.callbacks.includes(callback)) {
      this.callbacks.push(callback);
    }
    return () => {
      this.callbacks = this.callbacks.filter((cb) => cb !== callback);
    };
  }

  /**
   * Starts sensor fusion tracking.
   * Begins by trying BLE connection, falling back to Phone sensors if needed.
   */
  start(): void {
    this.stop(); // Stop any active streams first

    // 1. Subscribe to Redux store status changes to manage transition lifecycle
    this.storeUnsubscribe = store.subscribe(() => {
      const { connectionStatus, activeSource } = store.getState().sensor;

      if (activeSource === 'ble' && connectionStatus === 'unavailable') {
        this.switchToPhone();
      }
    });

    // 2. Start with BLE hardware
    this.switchToBle();
  }

  /**
   * Stop active sensors, clean up intervals and Redux listeners
   */
  stop(): void {
    this.clearBackgroundScan();
    this.detachActiveService();

    if (this.storeUnsubscribe) {
      this.storeUnsubscribe();
      this.storeUnsubscribe = null;
    }

    store.dispatch(setConnectionStatus('disconnected'));
  }

  private clearBackgroundScan() {
    if (this.backgroundScanInterval) {
      clearInterval(this.backgroundScanInterval);
      this.backgroundScanInterval = null;
    }
  }

  private detachActiveService() {
    if (this.activeServiceUnsubscribe) {
      this.activeServiceUnsubscribe();
      this.activeServiceUnsubscribe = null;
    }
    if (this.currentActiveService) {
      this.currentActiveService.stop();
      this.currentActiveService = null;
    }
  }

  /**
   * Switch the active sensor source to BLE hardware
   */
  private switchToBle() {
    this.clearBackgroundScan();
    this.detachActiveService();

    store.dispatch(setActiveSource('ble'));
    
    this.currentActiveService = bleSensorFusionService;
    const unsub = bleSensorFusionService.onSensorEvent(this.handleReading);
    this.activeServiceUnsubscribe = typeof unsub === 'function' ? unsub : null;
    
    bleSensorFusionService.start();
  }

  /**
   * Switch the active sensor source to phone fallback sensors
   */
  private switchToPhone() {
    this.clearBackgroundScan();
    this.detachActiveService();

    store.dispatch(setActiveSource('phone'));
    store.dispatch(setConnectionStatus('unavailable')); // Set status to show phone fallback indicator

    this.currentActiveService = phoneSensorFallbackService;
    const unsub = phoneSensorFallbackService.onSensorEvent(this.handleReading);
    this.activeServiceUnsubscribe = typeof unsub === 'function' ? unsub : null;

    phoneSensorFallbackService.start();
  }

  /**
   * Manual force reconnect trigger for development/diagnostics screen
   */
  forceReconnect() {
    this.switchToBle();
  }

  getSensorWindow(sampleCount?: number) {
    return phoneSensorFallbackService.getSensorWindow(sampleCount);
  }

  resetSensorBuffer() {
    phoneSensorFallbackService.resetSensorBuffer();
  }
}

export const sensorSourceManager = new SensorSourceManager();
export default sensorSourceManager;
