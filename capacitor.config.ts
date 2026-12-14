import type { CapacitorConfig } from '@capacitor/cli';

/*
 * Native shell configuration.
 *
 * The Android and iOS apps load the exact same bundle as the website (webDir
 * `dist`). The API is called over HTTPS with the origin `https://localhost`
 * (Android) or `capacitor://localhost` (iOS), so the API CORS allowlist must
 * include both origins — see backend/index.js and README-MOBILE.md.
 */
const config: CapacitorConfig = {
  appId: 'fr.dipahnt.hikayat',
  appName: 'حكايات إسلامية',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor'
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#F6FAF8'
  },
  ios: {
    backgroundColor: '#F6FAF8',
    contentInset: 'never'
  }
};

export default config;
