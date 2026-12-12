import { Platform, useColorScheme } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { registerBootTask } from '../services/fmhyBoot';
// registerBootTask registers a native background task (iOS/Android only). It is called at import
// time, and on web the router-server renders _layout.tsx during the server-rendering / JS-bundle
// phase, where expo-background-task's registerTaskAsync throws ERR_UNAVAILABLE. The background
// task is irrelevant on web (no native launcher), so skip it there to keep the web build green.
if (Platform.OS !== 'web') void registerBootTask();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <AnimatedSplashOverlay />
      <Stack screenOptions={{ headerShown: false }} />
    </ThemeProvider>
  );
}
