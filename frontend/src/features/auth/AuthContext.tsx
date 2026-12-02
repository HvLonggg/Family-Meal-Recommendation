import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';

import { apiPost, setAccessToken, setSessionHandlers } from '@/lib/api/client';
import type { AuthSession, AuthUser } from '@/features/auth/types';

interface LoginPayload {
  email: string;
  password: string;
  remember_me: boolean;
}

interface AuthContextValue {
  acceptSession: (session: AuthSession) => void;
  isLoading: boolean;
  login: (payload: LoginPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
  /** Phiên vừa hết hạn (không gia hạn được): trang đăng nhập hiện thông báo phù hợp. */
  sessionExpired: boolean;
  /** Cập nhật hồ sơ tài khoản trong bộ nhớ. */
  updateUser: (user: AuthUser) => void;
  user: AuthUser | null;
}

// Đăng xuất ở một tab thì các tab khác cũng thoát theo.
const LOGOUT_SIGNAL_KEY = 'bep-viet.auth.logout';

const AuthContext = createContext<AuthContextValue | null>(null);
interface RefreshOutcome {
  session: AuthSession | null;
  failure?: unknown;
}
let bootstrapPromise: Promise<RefreshOutcome> | null = null;

// Gợi ý (không phải bí mật) rằng trình duyệt này có thể đang có phiên: refresh token vẫn nằm trong
// cookie HttpOnly. '0' = đã biết là chưa đăng nhập → khách không gọi /auth/refresh (tránh 401 thừa).
// Chưa có giá trị (máy cũ, trước khi có cờ này) thì vẫn hỏi máy chủ một lần để không mất phiên.
const SESSION_HINT_KEY = 'bep-viet.auth.has-session';

function readSessionHint() {
  try {
    return localStorage.getItem(SESSION_HINT_KEY);
  } catch {
    return null;
  }
}

function writeSessionHint(hasSession: boolean) {
  try {
    localStorage.setItem(SESSION_HINT_KEY, hasSession ? '1' : '0');
  } catch {
    // Bộ nhớ bị chặn: vẫn gọi refresh như cũ ở lần sau.
  }
}

/** Máy chủ khẳng định không có/không còn phiên (khác với lỗi mạng hay máy chủ đang bận). */
function isRejectedSession(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

function bootstrapSession() {
  return revalidateSession();
}

/** Quay về từ Google: máy chủ vừa đặt cookie phiên qua redirect, chưa qua acceptSession. */
function isOAuthReturn() {
  return window.location.pathname.startsWith('/oauth-callback');
}

/**
 * Gia hạn phiên (dùng chung một yêu cầu cho mọi nơi gọi cùng lúc). `failure` có giá trị khi không
 * gia hạn được vì mạng/máy chủ (chưa biết phiên còn hay không), khác với máy chủ từ chối phiên.
 */
function refreshOutcome(): Promise<RefreshOutcome> {
  if (readSessionHint() === '0' && !isOAuthReturn()) return Promise.resolve({ session: null });
  if (!bootstrapPromise) {
    const pending = apiPost<AuthSession>('/auth/refresh').then(
      (session): RefreshOutcome => {
        writeSessionHint(true);
        return { session };
      },
      (error: unknown): RefreshOutcome => {
        if (isRejectedSession(error)) {
          writeSessionHint(false);
          return { session: null };
        }
        return { session: null, failure: error };
      },
    );
    bootstrapPromise = pending;
    void pending.finally(() => {
      if (bootstrapPromise === pending) bootstrapPromise = null;
    });
  }
  return bootstrapPromise;
}

function revalidateSession() {
  return refreshOutcome().then((outcome) => outcome.session);
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  const acceptSession = useCallback((session: AuthSession) => {
    bootstrapPromise = null;
    writeSessionHint(true);
    setAccessToken(session.access_token);
    setUser(session.user);
    setSessionExpired(false);
  }, []);

  useEffect(() => {
    setSessionHandlers({
      refresh: async () => {
        const { session, failure } = await refreshOutcome();
        // Mất mạng/máy chủ đang khởi động khi gia hạn: báo lỗi cho yêu cầu đang chạy nhưng
        // không đăng xuất. Chỉ đăng xuất khi máy chủ thật sự từ chối refresh token.
        if (failure !== undefined) {
          throw failure instanceof Error ? failure : new Error('Session refresh failed');
        }
        if (session) acceptSession(session);
        return Boolean(session);
      },
      expired: () => {
        setAccessToken(null);
        setUser(null);
        setSessionExpired(true);
      },
    });
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== LOGOUT_SIGNAL_KEY || !event.newValue) return;
      setAccessToken(null);
      setUser(null);
      bootstrapPromise = null;
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      setSessionHandlers(null);
      window.removeEventListener('storage', handleStorage);
    };
  }, [acceptSession]);

  useEffect(() => {
    let active = true;
    void bootstrapSession().then((session) => {
      if (!active) return;
      if (session) acceptSession(session);
      setIsLoading(false);
    });

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setAccessToken(null);
      setUser(null);
      setIsLoading(true);
      void revalidateSession().then((session) => {
        if (!active) return;
        if (session) acceptSession(session);
        setIsLoading(false);
      });
    };
    window.addEventListener('pageshow', handlePageShow);
    const handleHistoryNavigation = () => {
      setAccessToken(null);
      setUser(null);
      setIsLoading(true);
      void revalidateSession().then((session) => {
        if (!active) return;
        if (session) acceptSession(session);
        setIsLoading(false);
      });
    };
    window.addEventListener('popstate', handleHistoryNavigation);
    return () => {
      active = false;
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('popstate', handleHistoryNavigation);
    };
  }, [acceptSession]);

  const login = useCallback(
    async (payload: LoginPayload) => {
      const session = await apiPost<AuthSession>('/auth/login', payload);
      acceptSession(session);
      return session.user;
    },
    [acceptSession],
  );

  const logout = useCallback(async () => {
    try {
      await apiPost('/auth/logout');
    } finally {
      setAccessToken(null);
      setUser(null);
      setSessionExpired(false);
      bootstrapPromise = null;
      writeSessionHint(false);
      try {
        localStorage.setItem(LOGOUT_SIGNAL_KEY, String(Date.now()));
      } catch {
        // Trình duyệt chặn bộ nhớ cục bộ: tab hiện tại vẫn đăng xuất bình thường.
      }
    }
  }, []);

  const updateUser = useCallback((nextUser: AuthUser) => setUser(nextUser), []);

  const value = useMemo(
    () => ({ acceptSession, isLoading, login, logout, sessionExpired, updateUser, user }),
    [acceptSession, isLoading, login, logout, sessionExpired, updateUser, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth phải được sử dụng bên trong AuthProvider.');
  }
  return context;
}
