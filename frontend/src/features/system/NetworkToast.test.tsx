import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NetworkToast } from '@/features/system/NetworkToast';
import {
  CONNECTIVITY_DEBOUNCE_MS,
  NETWORK_TOAST_MS,
  featureForApiPath,
  featureForPath,
  requireOnline,
  resetNetworkToastForTest,
} from '@/features/system/networkToastStore';
import { ApiError, apiPost, OFFLINE_CODE } from '@/lib/api/client';

function goOffline() {
  act(() => {
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
  });
}

function goOnline() {
  act(() => {
    setOnline(true);
    window.dispatchEvent(new Event('online'));
  });
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

// Thẻ thông báo chỉ cần ngôn ngữ hiện tại.
vi.mock('@/features/i18n/I18nContext', () => ({ useI18n: () => ({ language: 'vi' }) }));

let online = true;

function setOnline(value: boolean) {
  online = value;
}

function renderToast() {
  return render(
    <>
      <NetworkToast />
      <a href="/account/settings">Cài đặt</a>
      <a href="/recipes">Kho món</a>
    </>,
  );
}

describe('NetworkToast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    online = true;
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    });
  });

  afterEach(() => {
    cleanup();
    act(() => resetNetworkToastForTest());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows a centred offline notice that disappears after 3 seconds', () => {
    renderToast();
    goOffline();
    wait(CONNECTIVITY_DEBOUNCE_MS);
    expect(screen.getByRole('status')).toHaveTextContent('Bạn đang ngoại tuyến');

    act(() => {
      vi.advanceTimersByTime(NETWORK_TOAST_MS - 1);
    });
    expect(screen.queryByRole('status')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('tells the user when the connection is back after an offline notice', () => {
    renderToast();
    goOffline();
    wait(CONNECTIVITY_DEBOUNCE_MS);
    goOnline();
    wait(CONNECTIVITY_DEBOUNCE_MS);
    expect(screen.getByRole('status')).toHaveTextContent('Đã kết nối lại');
  });

  it('stays quiet while the connection flaps on and off', () => {
    renderToast();
    for (let i = 0; i < 5; i += 1) {
      goOffline();
      wait(CONNECTIVITY_DEBOUNCE_MS / 3);
      goOnline();
      wait(CONNECTIVITY_DEBOUNCE_MS / 3);
    }
    wait(CONNECTIVITY_DEBOUNCE_MS);
    // Chưa từng báo ngoại tuyến thì cũng không báo "đã kết nối lại".
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('announces right away when the app opens offline', () => {
    setOnline(false);
    renderToast();
    expect(screen.getByRole('status')).toHaveTextContent('Bạn đang ngoại tuyến');
  });

  it('keeps the user on the page and explains when an online-only page is opened offline', () => {
    renderToast();
    setOnline(false);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      screen.getByText('Cài đặt').dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('Tài khoản cần kết nối mạng');
  });

  it('lets offline-capable pages open normally', () => {
    renderToast();
    setOnline(false);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      screen.getByText('Kho món').dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
  });

  it('can be closed early', () => {
    renderToast();
    act(() => {
      requireOnline('assistant');
    });
    // Đang trực tuyến: không báo gì.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    setOnline(false);
    act(() => {
      requireOnline('assistant');
    });
    expect(screen.getByRole('status')).toHaveTextContent('Hỏi Chú Rồng cần kết nối mạng');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng thông báo' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('blocks server writes while offline without sending a request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderToast();
    setOnline(false);
    let caught: unknown;
    await act(async () => {
      caught = await apiPost('/favorites', { slug: 'pho' }).catch((error: unknown) => error);
    });
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe(OFFLINE_CODE);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Lưu món cần kết nối mạng');
  });
});

describe('online feature rules', () => {
  it('maps pages and API paths to the feature that needs a connection', () => {
    expect(featureForPath('/login')).toBe('account');
    expect(featureForPath('/account/settings')).toBe('account');
    expect(featureForPath('/admin/users')).toBe('admin');
    expect(featureForPath('/recipes')).toBeNull();
    expect(featureForPath('/accounting')).toBeNull();
    expect(featureForApiPath('/assistant/chat')).toBe('assistant');
    expect(featureForApiPath('/cooking/plans')).toBe('planner');
    expect(featureForApiPath('/saved-meals')).toBe('favorites');
    expect(featureForApiPath('/unknown')).toBe('generic');
  });
});
