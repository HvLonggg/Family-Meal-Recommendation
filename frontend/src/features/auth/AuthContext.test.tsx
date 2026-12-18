import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiPost, setAccessToken, setSessionHandlers } from '@/lib/api/client';

import { AuthProvider, useAuth } from './AuthContext';

vi.mock('@/lib/api/client', () => ({
  apiPost: vi.fn(),
  setAccessToken: vi.fn(),
  setSessionHandlers: vi.fn(),
}));

function SessionProbe() {
  const { isLoading, sessionStalled, user } = useAuth();
  if (isLoading) return <div>loading</div>;
  return <div>{user?.email ?? (sessionStalled ? 'stalled' : 'signed-out')}</div>;
}

const sessionResponse = {
  access_token: 'session-access-token',
  token_type: 'bearer',
  expires_in: 900,
  user: {
    id: 'user-1',
    email: 'lan@example.com',
    phone_e164: null,
    full_name: 'Nguyễn Ngọc Lan',
    role: 'user',
    created_at: '2026-10-06T00:00:00Z',
  },
};

describe('AuthProvider browser history restoration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('revalidates the server session before revealing a page restored from BFCache', async () => {
    vi.mocked(apiPost)
      .mockResolvedValueOnce(sessionResponse)
      .mockRejectedValueOnce(Object.assign(new Error('Session expired'), { status: 401 }));

    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    const backNavigation = new Event('popstate');
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(backNavigation);
      window.dispatchEvent(restored);
    });

    await waitFor(() => expect(screen.getByText('signed-out')).toBeInTheDocument());
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(setAccessToken).toHaveBeenLastCalledWith(null);
  });

  it('keeps the user when a page restored from BFCache cannot reach the server', async () => {
    vi.mocked(apiPost)
      .mockResolvedValueOnce(sessionResponse)
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 0 }));
    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(restored);
    });

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('lan@example.com')).toBeInTheDocument());
    expect(setAccessToken).not.toHaveBeenLastCalledWith(null);
  });
});

describe('AuthProvider session hint', () => {
  const HINT = 'bep-viet.auth.has-session';
  const session = {
    access_token: 'session-access-token',
    token_type: 'bearer',
    expires_in: 900,
    user: {
      id: 'user-1',
      email: 'lan@example.com',
      phone_e164: null,
      full_name: 'Nguyễn Ngọc Lan',
      role: 'user',
      created_at: '2026-10-06T00:00:00Z',
    },
  };
  const unauthorized = Object.assign(new Error('Unauthorized'), { status: 401 });

  function renderProbe() {
    return render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it('asks the server once on a browser without a hint and remembers a guest', async () => {
    vi.mocked(apiPost).mockRejectedValueOnce(unauthorized);
    renderProbe();
    expect(await screen.findByText('signed-out')).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith('/auth/refresh');
    expect(localStorage.getItem(HINT)).toBe('0');
  });

  it('does not call /auth/refresh for a known guest', async () => {
    localStorage.setItem(HINT, '0');
    renderProbe();
    expect(await screen.findByText('signed-out')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('keeps the hint when the refresh fails because of the network', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderProbe();
    // Chưa liên lạc được máy chủ: chưa biết đăng nhập hay chưa, không coi là khách.
    expect(await screen.findByText('stalled')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('1');
  });

  it('does not sign the user out when renewing fails because of the network', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    const handlers = vi.mocked(setSessionHandlers).mock.calls.at(-1)?.[0];
    expect(handlers).toBeTruthy();

    // Mất mạng / máy chủ đang khởi động: ném lỗi để yêu cầu đang chạy báo lỗi, không đăng xuất.
    const offline = Object.assign(new Error('network'), { status: 0, code: 'NETWORK_ERROR' });
    vi.mocked(apiPost).mockRejectedValueOnce(offline);
    await expect(handlers!.refresh()).rejects.toBe(offline);
    expect(localStorage.getItem(HINT)).toBe('1');

    // Máy chủ từ chối refresh token: báo không gia hạn được để client đăng xuất.
    vi.mocked(apiPost).mockRejectedValueOnce(unauthorized);
    await expect(handlers!.refresh()).resolves.toBe(false);
    expect(localStorage.getItem(HINT)).toBe('0');
  });

  it('restores the session after a Google sign-in even for a known guest', async () => {
    localStorage.setItem(HINT, '0');
    window.history.replaceState(null, '', '/oauth-callback?status=success');
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('1');
  });

  it('marks the browser after sign-in and clears it on sign-out', async () => {
    localStorage.setItem(HINT, '0');
    function Actions() {
      const { login, logout } = useAuth();
      return (
        <>
          <button
            onClick={() =>
              void login({ email: 'lan@example.com', password: 'secret', remember_me: false })
            }
            type="button"
          >
            login
          </button>
          <button onClick={() => void logout()} type="button">
            logout
          </button>
        </>
      );
    }
    render(
      <AuthProvider>
        <Actions />
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('signed-out')).toBeInTheDocument();
    vi.mocked(apiPost).mockResolvedValueOnce(session);
    fireEvent.click(screen.getByRole('button', { name: 'login' }));
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('1');
    vi.mocked(apiPost).mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'logout' }));
    await waitFor(() => expect(screen.getByText('signed-out')).toBeInTheDocument());
    expect(localStorage.getItem(HINT)).toBe('0');
  });
});

describe('AuthProvider persistent login', () => {
  const HINT = 'bep-viet.auth.has-session';
  const PENDING_LOGOUT = 'bep-viet.auth.pending-logout';
  const networkDown = Object.assign(new Error('network'), { status: 0, code: 'NETWORK_ERROR' });
  const unauthorized = Object.assign(new Error('Unauthorized'), { status: 401 });
  const refreshCalls = () =>
    vi.mocked(apiPost).mock.calls.filter(([path]) => path === '/auth/refresh');

  function renderProbe() {
    return render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('restores the session on app start from the refresh cookie', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(sessionResponse);
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith('/auth/refresh');
    expect(setAccessToken).toHaveBeenCalledWith('session-access-token');
  });

  it('shares one refresh request between concurrent callers (single flight)', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(sessionResponse);
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    const handlers = vi.mocked(setSessionHandlers).mock.calls.at(-1)?.[0];
    expect(handlers).toBeTruthy();
    vi.mocked(apiPost).mockClear();

    let resolveRefresh: (value: typeof sessionResponse) => void = () => undefined;
    vi.mocked(apiPost).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const results = Promise.all([handlers!.refresh(), handlers!.refresh(), handlers!.refresh()]);
    resolveRefresh(sessionResponse);
    await expect(results).resolves.toEqual([true, true, true]);
    expect(refreshCalls()).toHaveLength(1);
  });

  it('does not sign the user out when the network is down at start, and recovers by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockRejectedValueOnce(networkDown).mockResolvedValueOnce(sessionResponse);
    renderProbe();

    // Chưa biết có đăng nhập hay không: không phải "signed-out", và cờ phiên vẫn còn.
    expect(await screen.findByText('stalled')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('1');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    expect(refreshCalls()).toHaveLength(2);
  });

  it('retries immediately when the connection comes back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockRejectedValueOnce(networkDown).mockResolvedValueOnce(sessionResponse);
    renderProbe();
    expect(await screen.findByText('stalled')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
  });

  it('keeps the guest state when the server rejects the cookie while retrying', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockRejectedValueOnce(networkDown).mockRejectedValueOnce(unauthorized);
    renderProbe();
    expect(await screen.findByText('stalled')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    expect(await screen.findByText('signed-out')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('0');
  });

  it('renews the session in the background before the access token expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost)
      .mockResolvedValueOnce(sessionResponse)
      .mockResolvedValueOnce({ ...sessionResponse, access_token: 'renewed-token' });
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    expect(refreshCalls()).toHaveLength(1);

    // 900 s - 90 s = 810 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(811_000);
    });
    await waitFor(() => expect(refreshCalls()).toHaveLength(2));
    expect(setAccessToken).toHaveBeenLastCalledWith('renewed-token');
    expect(screen.getByText('lan@example.com')).toBeInTheDocument();
  });

  it('renews right away when the app is brought back after a long time away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost)
      .mockResolvedValueOnce(sessionResponse)
      .mockResolvedValueOnce({ ...sessionResponse, access_token: 'resumed-token' });
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(refreshCalls()).toHaveLength(2));
    expect(setAccessToken).toHaveBeenLastCalledWith('resumed-token');
  });

  it('keeps the user signed in when a background renewal hits a network error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost)
      .mockResolvedValueOnce(sessionResponse)
      .mockRejectedValueOnce(networkDown)
      .mockResolvedValueOnce({ ...sessionResponse, access_token: 'second-try' });
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(811_000);
    });
    await waitFor(() => expect(refreshCalls()).toHaveLength(2));
    expect(screen.getByText('lan@example.com')).toBeInTheDocument();
    expect(localStorage.getItem(HINT)).toBe('1');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await waitFor(() => expect(refreshCalls()).toHaveLength(3));
    expect(setAccessToken).toHaveBeenLastCalledWith('second-try');
  });

  it('ignores a plain history navigation shortly after a refresh', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(sessionResponse);
    renderProbe();
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('popstate'));
    });
    expect(refreshCalls()).toHaveLength(1);
    expect(screen.getByText('lan@example.com')).toBeInTheDocument();
  });

  it('signs out for good: logout sends the request and remembers the guest state', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(sessionResponse);
    function LogoutButton() {
      const { logout } = useAuth();
      return (
        <button onClick={() => void logout()} type="button">
          logout
        </button>
      );
    }
    render(
      <AuthProvider>
        <LogoutButton />
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
    vi.mocked(apiPost).mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'logout' }));
    await waitFor(() => expect(screen.getByText('signed-out')).toBeInTheDocument());
    expect(apiPost).toHaveBeenCalledWith('/auth/logout');
    expect(localStorage.getItem(PENDING_LOGOUT)).toBeNull();
    expect(localStorage.getItem(HINT)).toBe('0');
  });

  it('still signs out locally when offline and revokes the cookie once back online', async () => {
    localStorage.setItem(HINT, '1');
    vi.mocked(apiPost).mockResolvedValueOnce(sessionResponse);
    function LogoutButton() {
      const { logout } = useAuth();
      return (
        <button onClick={() => void logout()} type="button">
          logout
        </button>
      );
    }
    render(
      <AuthProvider>
        <LogoutButton />
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();

    vi.mocked(apiPost).mockRejectedValueOnce(networkDown);
    fireEvent.click(screen.getByRole('button', { name: 'logout' }));
    await waitFor(() => expect(screen.getByText('signed-out')).toBeInTheDocument());
    expect(localStorage.getItem(PENDING_LOGOUT)).not.toBeNull();

    vi.mocked(apiPost).mockClear();
    vi.mocked(apiPost).mockResolvedValueOnce(undefined);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/auth/logout'));
    await waitFor(() => expect(localStorage.getItem(PENDING_LOGOUT)).toBeNull());
  });
});
