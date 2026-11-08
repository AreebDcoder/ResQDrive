import React, { createContext, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { darkColors, lightColors } from './tokens';

export type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'resqdrive_theme';

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  colors: typeof darkColors;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * ThemeProvider — manages light/dark theme for the mobile app.
 *
 * - Default theme: follows system preference via useColorScheme()
 * - User can manually toggle via setTheme/toggleTheme
 * - Batch 13: Theme preference persisted to AsyncStorage
 * - Exposes `useTheme()` hook for components to access current theme + colors
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // App is permanently locked to Dark Mode
  const theme: Theme = 'dark';
  const setTheme = (_next: Theme) => {};
  const toggleTheme = () => {};
  const colors = darkColors;

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme, colors }}>
      {children}
    </ThemeContext.Provider>
  );
}

export { ThemeContext };
