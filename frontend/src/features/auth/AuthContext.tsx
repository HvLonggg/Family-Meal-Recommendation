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
  /**
   * Chưa khôi phục được phiên vì mạng/máy chủ (đang thử lại ngầm): chưa biết người dùng có đăng
   * nhập hay không, nên các trang riêng tư chờ chứ không đẩy về trang đăng nhập.
   */
  sessionStalled: boolean;
  /** Cập nhật hồ sơ tài khoản trong bộ nhớ. */
  updateUser: (user: AuthUser) => void;
  user: AuthUser | null;
}

// Đăng xuất ở một tab thì các tab khác cũng thoát theo.
const LOGOUT_SIGNAL_KEY = 'bep-viet.auth.logout';
// Người dùng đã bấm đăng xuất nhưng chưa báo được cho máy chủ (mất mạng): gửi lại khi có mạng để
// cookie refresh bị thu hồi thật, không chỉ tạm quên ở trình duyệt.
const PENDING_LOGOUT_KEY = 'bep-viet.auth.pending-logout';

// Gia hạn access token trước khi hết hạn chừng này (access token sống 15 phút).
const RENEW_LEAD_MS = 90_000;
const MIN_RENEW_DELAY_MS = 5_000;
// Quay lại ứng dụng khi access token còn dưới ngần này thì gia hạn ngay.
const RESUME_RENEW_WINDOW_MS = 120_000;
// Gia hạn ngầm thất bại vì mạng: thử lại sau ngần này.
const RENEW_RETRY_MS = 30_000;
// Không khôi phục được phiên lúc mở app (mất mạng, máy chủ gói miễn phí đang khởi động): thử lại
// theo nhịp tăng dần rồi giữ nhịp cuối; có mạng/quay lại app thì thử ngay.
const RESTORE_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
// Quay lại bằng nút Back trong app: chỉ kiểm tra lại với máy chủ nếu lần gia hạn cuối đã cũ.
const REVALIDATE_MIN_INTERVAL_MS = 60_000;

const AuthContext = createContext<AuthContextValue | null>(null);
interface RefreshOutcome {
  session: AuthSession | null;
  failure?: unknown;
}
let bootstrapPromise: Promise<RefreshOutcome> | null = null;
let lastRefreshAt = 0;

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
        lastRefreshAt = Date.now();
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

function setPendingLogout(pending: boolean) {
  try {
    if (pending) localStorage.setItem(PENDING_LOGOUT_KEY, String(Date.now()));
    else localStorage.removeItem(PENDING_LOGOUT_KEY);
  } catch {
    // Bộ nhớ bị chặn: bỏ qua, đăng xuất tại chỗ vẫn có hiệu lực.
  }
}

/** Gửi lại yêu cầu đăng xuất còn dang dở (nếu có). Lỗi mạng thì giữ cờ để thử lại lần sau. */
async function flushPendingLogout() {
  let pending: string | null;
  try {
    pending = localStorage.getItem(PENDING_LOGOUT_KEY);
  } catch {
    return;
  }
  if (!pending) return;
  try {
    await apiPost('/auth/logout');
    setPendingLogout(false);
  } catch (error) {
    if (isRejectedSession(error)) setPendingLogout(false);
  }
}

export function AuthProvider({ children }: PropsWithChildren) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionStalled, setSessionStalled] = useState(false);
  const [accessExpiresAt, setAccessExpiresAt] = useState(0);
  const signedIn = user !== null;

  const acceptSession = useCallback((session: AuthSession) => {
    bootstrapPromise = null;
    lastRefreshAt = Date.now();
    writeSessionHint(true);
    setAccessToken(session.access_token);
    setAccessExpiresAt(Date.now() + session.expires_in * 1000);
    // Gia hạn ngầm định kỳ: giữ nguyên đối tượng nếu hồ sơ không đổi để không vẽ lại cả ứng dụng.
    setUser((previous) =>
      previous && JSON.stringify(previous) === JSON.stringify(session.user)
        ? previous
        : session.user,
    );
    setSessionExpired(false);
    setSessionStalled(false);
  }, []);

  /** Máy chủ đã từ chối phiên: quên người dùng ở giao diện. */
  const dropSession = useCallback((expired: boolean) => {
    setAccessToken(null);
    setAccessExpiresAt(0);
    setUser(null);
    setSessionStalled(false);
    if (expired) setSessionExpired(true);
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
      expired: () => dropSession(true),
    });
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== LOGOUT_SIGNAL_KEY || !event.newValue) return;
      dropSession(false);
      bootstrapPromise = null;
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      setSessionHandlers(null);
      window.removeEventListener('storage', handleStorage);
    };
  }, [acceptSession, dropSession]);

  // Mở app: khôi phục phiên từ cookie refresh. Chỉ khi máy chủ từ chối mới coi là chưa đăng nhập;
  // mất mạng/máy chủ đang khởi động thì giữ nguyên nghi vấn và thử lại ngầm (không đẩy ra đăng nhập).
  useEffect(() => {
    let active = true;
    let stalled = false;
    let attempt = 0;
    let retryTimer: number | undefined;

    const restore = () => {
      window.clearTimeout(retryTimer);
      void refreshOutcome().then((outcome) => {
        if (!active) return;
        if (outcome.session) {
          stalled = false;
          attempt = 0;
          acceptSession(outcome.session);
        } else if (outcome.failure === undefined) {
          stalled = false;
          setSessionStalled(false);
        } else {
          stalled = true;
          setSessionStalled(true);
          const delay =
            RESTORE_RETRY_DELAYS_MS[Math.min(attempt, RESTORE_RETRY_DELAYS_MS.length - 1)];
          attempt += 1;
          retryTimer = window.setTimeout(restore, delay);
        }
        setIsLoading(false);
      });
    };
    void flushPendingLogout();
    restore();

    const retryNow = () => {
      void flushPendingLogout();
      if (stalled && document.visibilityState !== 'hidden') restore();
    };
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', retryNow);

    // Trang được khôi phục từ bộ nhớ đệm trình duyệt (BFCache): ẩn nội dung riêng tư cho tới khi
    // máy chủ xác nhận phiên còn hiệu lực. Lỗi mạng thì giữ nguyên người dùng, không đăng xuất.
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setIsLoading(true);
      void refreshOutcome().then((outcome) => {
        if (!active) return;
        if (outcome.session) acceptSession(outcome.session);
        else if (outcome.failure === undefined) dropSession(false);
        setIsLoading(false);
      });
    };
    window.addEventListener('pageshow', handlePageShow);

    // Nút Back/Forward trong app: kiểm tra ngầm (không nháy giao diện, không đăng xuất vì lỗi mạng).
    const handleHistoryNavigation = () => {
      if (Date.now() - lastRefreshAt < REVALIDATE_MIN_INTERVAL_MS) return;
      void refreshOutcome().then((outcome) => {
        if (!active) return;
        if (outcome.session) acceptSession(outcome.session);
        else if (outcome.failure === undefined) dropSession(false);
      });
    };
    window.addEventListener('popstate', handleHistoryNavigation);
    return () => {
      active = false;
      window.clearTimeout(retryTimer);
      window.removeEventListener('online', retryNow);
      document.removeEventListener('visibilitychange', retryNow);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('popstate', handleHistoryNavigation);
    };
  }, [acceptSession, dropSession]);

  // Đang đăng nhập: gia hạn access token ngầm trước khi hết hạn, và ngay khi quay lại app sau thời
  // gian dài (mở lại từ nền, bật máy). Cũng đồng thời làm mới cookie refresh (sliding).
  useEffect(() => {
    if (!signedIn || !accessExpiresAt) return undefined;
    let active = true;
    let timer: number | undefined;
    const renew = () => {
      window.clearTimeout(timer);
      void refreshOutcome().then((outcome) => {
        if (!active) return;
        if (outcome.session) acceptSession(outcome.session);
        else if (outcome.failure === undefined) dropSession(true);
        else timer = window.setTimeout(renew, RENEW_RETRY_MS);
      });
    };
    const delay = Math.max(MIN_RENEW_DELAY_MS, accessExpiresAt - RENEW_LEAD_MS - Date.now());
    timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') renew();
    }, delay);
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      if (accessExpiresAt - Date.now() < RESUME_RENEW_WINDOW_MS) renew();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [accessExpiresAt, acceptSession, dropSession, signedIn]);

  const login = useCallback(
    async (payload: LoginPayload) => {
      const session = await apiPost<AuthSession>('/auth/login', payload);
      setPendingLogout(false);
      acceptSession(session);
      return session.user;
    },
    [acceptSession],
  );

  const logout = useCallback(async () => {
    // Người dùng tự đăng xuất là cách duy nhất để thoát: quên phiên tại chỗ ngay, còn việc thu hồi
    // trên máy chủ thì gửi lại khi có mạng nếu lần này không tới được.
    setPendingLogout(true);
    try {
      await apiPost('/auth/logout');
      setPendingLogout(false);
    } catch (error) {
      if (isRejectedSession(error)) setPendingLogout(false);
    } finally {
      dropSession(false);
      setSessionExpired(false);
      bootstrapPromise = null;
      writeSessionHint(false);
      try {
        localStorage.setItem(LOGOUT_SIGNAL_KEY, String(Date.now()));
      } catch {
        // Trình duyệt chặn bộ nhớ cục bộ: tab hiện tại vẫn đăng xuất bình thường.
      }
    }
  }, [dropSession]);

  const updateUser = useCallback((nextUser: AuthUser) => setUser(nextUser), []);

  const value = useMemo(
    () => ({
      acceptSession,
      isLoading,
      login,
      logout,
      sessionExpired,
      sessionStalled,
      updateUser,
      user,
    }),
    [acceptSession, isLoading, login, logout, sessionExpired, sessionStalled, updateUser, user],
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
