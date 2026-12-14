/*
 * Native shell helpers.
 *
 * The app is the same React bundle everywhere: in a browser, and inside the
 * Capacitor WebView on Android and iOS. This module is the only place that
 * knows the difference. It must stay safe on the web build and in tests.
 */

type ConnectivityDetail = { online: boolean };

export function isNativeApp(): boolean {
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(capacitor?.isNativePlatform?.());
}

export function currentOnlineState(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

/** Subscribes to browser events and, on a device, to the native Network plugin. */
export function subscribeConnectivity(listener: (online: boolean) => void): () => void {
  let disposed = false;
  let removeNative: (() => void) | null = null;

  const emit = (online: boolean) => {
    if (!disposed) listener(online);
  };
  const handleOnline = () => emit(true);
  const handleOffline = () => emit(false);
  const handleCustom = (event: Event) => {
    const detail = (event as CustomEvent<ConnectivityDetail>).detail;
    if (detail && typeof detail.online === 'boolean') emit(detail.online);
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  window.addEventListener('connectivity:change', handleCustom);

  if (isNativeApp()) {
    import('@capacitor/network')
      .then(async ({ Network }) => {
        if (disposed) return;
        const status = await Network.getStatus();
        emit(status.connected);
        const handle = await Network.addListener('networkStatusChange', (next) => emit(next.connected));
        removeNative = () => { void handle.remove(); };
      })
      .catch(() => {
        /* The browser events above already cover the common case. */
      });
  }

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('connectivity:change', handleCustom);
    removeNative?.();
  };
}

export function dispatchConnectivity(online: boolean): void {
  window.dispatchEvent(new CustomEvent<ConnectivityDetail>('connectivity:change', { detail: { online } }));
}

/**
 * Applies the mobile-only chrome (safe areas, no pull-to-refresh) and wires the
 * Android hardware back button. Returns synchronously; native listeners are
 * attached lazily so a browser build never loads them.
 */
export function initMobileShell(): void {
  const root = document.documentElement;
  if (isNativeApp()) {
    root.classList.add('native-app');
    document.body.classList.add('native-app');
  }

  if (!isNativeApp()) return;

  import('@capacitor/app')
    .then(({ App }) => {
      void App.addListener('backButton', ({ canGoBack }) => {
        const historyIndex = (window.history.state as { idx?: number } | null)?.idx ?? 0;
        if (canGoBack && historyIndex > 0) {
          window.history.back();
          return;
        }
        void App.exitApp();
      });
      return App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) dispatchConnectivity(currentOnlineState());
      });
    })
    .catch(() => {
      /* Non-fatal: the hardware button keeps its default behaviour. */
    });
}
