import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { ApiError, api, clearAuthState, type PlatformUser, type ReaderSubscription } from '@/lib/api';
import { clearPrivateCache } from '@/lib/offline/cache';
import { activeSubscription } from '@/lib/subscription';

/*
 * The last known profile is kept on the device so the app opens without a
 * network, and so a paid plan stays visible offline. It is scoped to one token
 * and removed on logout; only a 401 from the API ends the session.
 */
const USER_SNAPSHOT_KEY = 'storiesUserSnapshot';
const USER_SNAPSHOT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function readUserSnapshot(): PlatformUser | null {
  try {
    const raw = localStorage.getItem(USER_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { user?: PlatformUser; savedAt?: number };
    if (!parsed?.user || !parsed.savedAt) return null;
    if (Date.now() - parsed.savedAt > USER_SNAPSHOT_MAX_AGE_MS) return null;
    return parsed.user;
  } catch {
    return null;
  }
}

function writeUserSnapshot(user: PlatformUser) {
  try {
    localStorage.setItem(USER_SNAPSHOT_KEY, JSON.stringify({ user, savedAt: Date.now() }));
  } catch {
    /* Storage full or disabled: the live session still works. */
  }
}

function clearUserSnapshot() {
  try {
    localStorage.removeItem(USER_SNAPSHOT_KEY);
  } catch {
    /* ignore */
  }
}

interface AuthContextValue {
  user: PlatformUser | null;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<void>;
  requestPasswordResetCode: (email: string, language: 'ar' | 'en' | 'fr', accountType: 'reader' | 'admin') => Promise<string>;
  verifyPasswordResetCode: (email: string, code: string, accountType: 'reader' | 'admin') => Promise<string>;
  resetPassword: (email: string, password: string, resetToken: string, accountType: 'reader' | 'admin') => Promise<string>;
  adminLogin: (email: string, password: string) => Promise<string>;
  verifyAdminCode: (email: string, code: string) => Promise<{ requiresTwoFactor: boolean }>;
  verifyAdminTwoFactor: (code: string) => Promise<void>;
  requestReaderRegistrationCode: (email: string, language: 'ar' | 'en' | 'fr') => Promise<string>;
  verifyReaderRegistrationCode: (email: string, code: string) => Promise<string>;
  registerReader: (data: { firstName: string; lastName: string; email: string; password: string; language: 'ar' | 'en' | 'fr' }, verificationToken: string) => Promise<string>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  /** The plan that currently opens paid content, if any. */
  subscription: ReaderSubscription | null;
}

const StoryAuthContext = createContext<AuthContextValue | undefined>(undefined);

export function StoryAuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<PlatformUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshUser = async () => {
    try {
      const response = await api.get<{ user: PlatformUser; subscriptions?: ReaderSubscription[]; csrfToken?: string }>('/auth/me');
      const nextUser = { ...response.user, subscriptions: response.subscriptions || [] };
      setUser(nextUser);
      writeUserSnapshot(nextUser);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        // Only the server can prove the session is over.
        clearAuthState();
        clearUserSnapshot();
        void clearPrivateCache();
        setUser(null);
        setError(caught.message);
      } else {
        // Offline (or timeout): keep the token and open with the last profile,
        // which still carries the plan bought on the website.
        const cachedUser = readUserSnapshot();
        setUser(cachedUser);
        setError(cachedUser ? null : (caught instanceof Error ? caught.message : 'Impossible de vérifier la session.'));
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void refreshUser();
  }, []);

  useEffect(() => {
    const handleExpiredSession = () => {
      clearAuthState();
      clearUserSnapshot();
      void clearPrivateCache();
      setUser(null);
      setError(null);
      setIsLoading(false);
      const language = location.pathname.match(/^\/(ar|en|fr)(?:\/|$)/)?.[1] || 'ar';
      const isAdminApp = import.meta.env.VITE_APP_TARGET === 'admin';
      navigate(`/${language}/${isAdminApp ? 'admin/login' : 'login'}`, { replace: true });
    };
    window.addEventListener('story-auth:expired', handleExpiredSession);
    return () => window.removeEventListener('story-auth:expired', handleExpiredSession);
  }, [location.pathname, navigate]);

  const login = async (email: string, password: string) => {
    const response = await api.post<{ user: PlatformUser; csrfToken?: string }>('/auth/login', { email, password });
    setUser(response.user);
    setError(null);
    await refreshUser();
  };

  const requestPasswordResetCode = async (
    email: string,
    language: 'ar' | 'en' | 'fr',
    accountType: 'reader' | 'admin'
  ) => {
    const response = await api.post<{ message: string }>('/auth/password/request-code', { email, language, accountType });
    return response.message;
  };

  const verifyPasswordResetCode = async (email: string, code: string, accountType: 'reader' | 'admin') => {
    const response = await api.post<{ resetToken: string }>(
      '/auth/password/verify-code',
      { email, code, accountType }
    );
    return response.resetToken;
  };

  const resetPassword = async (
    email: string,
    password: string,
    resetToken: string,
    accountType: 'reader' | 'admin'
  ) => {
    const response = await api.postWithBearer<{ message: string }>(
      '/auth/password/reset',
      { email, password, accountType },
      resetToken
    );
    return response.message;
  };

  const adminLogin = async (email: string, password: string) => {
    const response = await api.post<{ message: string }>('/admin/auth/login', { email, password });
    return response.message;
  };

  const verifyAdminCode = async (email: string, code: string) => {
    const response = await api.post<{ user?: PlatformUser; csrfToken?: string; requiresTwoFactor?: boolean }>('/admin/auth/verify-code', { email, code });
    if (response?.requiresTwoFactor) {
      // Le code e-mail est validé, mais la session attend le code FA (TOTP).
      return { requiresTwoFactor: true };
    }
    setUser(response.user as PlatformUser);
    setError(null);
    await refreshUser();
    return { requiresTwoFactor: false };
  };

  const verifyAdminTwoFactor = async (code: string) => {
    await api.post('/admin/auth/2fa/verify', { code });
    setError(null);
    await refreshUser();
  };

  const requestReaderRegistrationCode = async (email: string, language: 'ar' | 'en' | 'fr') => {
    const response = await api.post<{ message: string }>('/reader/auth/register/request-code', { email, language });
    return response.message;
  };

  const verifyReaderRegistrationCode = async (email: string, code: string) => {
    const response = await api.post<{ verificationToken: string }>('/reader/auth/register/verify-code', { email, code });
    return response.verificationToken;
  };

  const registerReader = async (
    data: { firstName: string; lastName: string; email: string; password: string; language: 'ar' | 'en' | 'fr' },
    verificationToken: string
  ) => {
    const response = await api.postWithBearer<{ message: string }>('/reader/auth/register', data, verificationToken);
    return response.message;
  };

  const logout = async () => {
    const request = api.post('/auth/logout', {}).catch(() => {
      /* The local session is cleared even if the network is unavailable. */
    });
    clearAuthState();
    clearUserSnapshot();
    setUser(null);
    setError(null);
    // Private cached pages must not outlive the session on this device.
    void clearPrivateCache();
    await request;
  };

  const subscription = useMemo(() => activeSubscription(user), [user]);

  return <StoryAuthContext.Provider value={{
    user, isLoading, error, login, requestPasswordResetCode, verifyPasswordResetCode, resetPassword,
    adminLogin, verifyAdminCode, verifyAdminTwoFactor,
    requestReaderRegistrationCode, verifyReaderRegistrationCode, registerReader,
    logout, refreshUser, subscription
  }}>{children}</StoryAuthContext.Provider>;
}

export function useStoryAuth() {
  const context = useContext(StoryAuthContext);
  if (!context) throw new Error('useStoryAuth doit être utilisé dans StoryAuthProvider.');
  return context;
}
