import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

/** Thông báo đẩy của public/sw.js: chuông bếp, nhắc bữa, bấm nút trên thông báo. */
const ORIGIN = 'https://bep.test';

type Client = {
  url: string;
  visibilityState: 'visible' | 'hidden';
  postMessage: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  navigate: ReturnType<typeof vi.fn>;
};

function client(path: string, visibilityState: 'visible' | 'hidden' = 'hidden'): Client {
  return {
    url: `${ORIGIN}${path}`,
    visibilityState,
    postMessage: vi.fn(),
    focus: vi.fn(() => Promise.resolve()),
    navigate: vi.fn(() => Promise.resolve()),
  };
}

function loadWorker(windows: Client[], fetchOk = true) {
  const listeners = new Map<string, (event: unknown) => void>();
  const showNotification = vi.fn<
    (title: string, options: Record<string, unknown>) => Promise<void>
  >(() => Promise.resolve());
  const openWindow = vi.fn(() => Promise.resolve());
  const fetch = vi.fn(() => Promise.resolve({ ok: fetchOk }));
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      registration: { showNotification },
      clients: { matchAll: vi.fn(() => Promise.resolve(windows)), openWindow, claim: vi.fn() },
      skipWaiting: vi.fn(),
    },
    caches: { open: vi.fn(), keys: vi.fn(() => Promise.resolve([])), delete: vi.fn() },
    fetch,
    URL,
    JSON,
    Date,
    Promise,
    Response,
    Request,
    Set,
    Error,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  };
  vm.runInContext(
    readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8'),
    vm.createContext(sandbox),
  );

  async function push(data: Record<string, unknown>) {
    const waits: Promise<unknown>[] = [];
    listeners.get('push')?.({
      data: { json: () => data },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    await Promise.all(waits);
  }

  async function click(data: Record<string, unknown>, action = '') {
    const waits: Promise<unknown>[] = [];
    const close = vi.fn();
    listeners.get('notificationclick')?.({
      action,
      notification: { data, close },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    await Promise.all(waits);
    return close;
  }

  return { push, click, showNotification, openWindow, fetch };
}

const TIMER = {
  kind: 'cook-timer',
  title: 'Hết giờ · Hầm xương',
  body: 'Đã đủ 30 phút.',
  tag: 'cook-timer-t1',
  timer_id: 't1',
  action_token: 'token-123456789012',
  url: '/cook?dish=pho&timer=t1',
};

describe('service worker notifications', () => {
  it('shows a sticky timer alarm with actions and a monochrome badge', async () => {
    const worker = loadWorker([client('/recipes', 'visible')]);
    await worker.push(TIMER);
    expect(worker.showNotification).toHaveBeenCalledTimes(1);
    const [title, options] = worker.showNotification.mock.calls[0]!;
    expect(title).toBe('Hết giờ · Hầm xương');
    expect(options).toMatchObject({
      tag: 'cook-timer-t1',
      renotify: true,
      requireInteraction: true,
      badge: '/icons/notification-badge.png',
      data: { kind: 'cook-timer', url: '/cook?dish=pho&timer=t1', timer_id: 't1' },
    });
    expect((options.actions as { title: string }[]).map((action) => action.title)).toEqual([
      'Tắt chuông',
      'Thêm 5 phút',
    ]);
  });

  it('lets a visible cook page ring by itself instead of duplicating the alarm', async () => {
    const cook = client('/cook', 'visible');
    const worker = loadWorker([cook]);
    await worker.push(TIMER);
    expect(worker.showNotification).not.toHaveBeenCalled();
    expect(cook.postMessage).toHaveBeenCalledWith({ type: 'cook-timer-due', timerId: 't1' });
  });

  it('shows gentle reminders that never open external links', async () => {
    const worker = loadWorker([]);
    await worker.push({
      kind: 'meal-reminder',
      title: 'Đến giờ chuẩn bị bữa tối',
      body: 'Canh chua cá',
      url: 'https://evil.test',
    });
    const [, options] = worker.showNotification.mock.calls[0]!;
    expect(options).toMatchObject({ requireInteraction: false, data: { url: '/' } });
  });

  it('stops the alarm from the notification without opening the app', async () => {
    const worker = loadWorker([]);
    await worker.click({ ...TIMER, kind: 'cook-timer' }, 'done');
    expect(worker.fetch).toHaveBeenCalledWith(
      '/api/v1/cooking/timers/t1/notification-action',
      expect.objectContaining({
        method: 'POST',
        body: '{"action":"done","token":"token-123456789012"}',
      }),
    );
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it('falls back to opening the cook page when the server call fails', async () => {
    const worker = loadWorker([], false);
    await worker.click({ ...TIMER, kind: 'cook-timer' }, 'snooze');
    expect(worker.openWindow).toHaveBeenCalledWith('/cook?dish=pho&timer=t1&timerAction=snooze');
  });

  it('hands actions to an open cook page and focuses an existing tab on tap', async () => {
    const cook = client('/cook');
    const worker = loadWorker([cook]);
    await worker.click({ ...TIMER }, 'done');
    expect(cook.postMessage).toHaveBeenCalledWith({
      type: 'cook-timer-action',
      timerId: 't1',
      action: 'done',
    });
    expect(cook.focus).not.toHaveBeenCalled();
    const planner = client('/planner');
    const other = loadWorker([planner]);
    await other.click({ kind: 'meal-reminder', url: '/planner?date=2026-12-19' });
    expect(planner.focus).toHaveBeenCalled();
    expect(planner.navigate).toHaveBeenCalledWith(`${ORIGIN}/planner?date=2026-12-19`);
  });
});
