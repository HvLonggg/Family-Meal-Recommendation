import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NetworkToast } from '@/features/system/NetworkToast';
import {
  NETWORK_TOAST_MS,
  featureForApiPath,
  featureForPath,
  requireOnline,
  resetNetworkToastForTest,
} from '@/features/system/networkToastStore';
import { ApiError, apiPost, OFFLINE_CODE } from '@/lib/api/client';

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
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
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

  it('tells the user when the connection is back', () => {
    renderToast();
    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Đã kết nối lại');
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
