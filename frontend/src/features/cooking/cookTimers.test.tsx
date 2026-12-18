import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { encodeWav, resetAlarmForTests, synthesizeChime } from '@/features/cooking/alarm';
import type { ServerTimer } from '@/features/cooking/cookingApi';
import { mergeServerTimers, useCookTimers, type CookTimer } from '@/features/cooking/useCookTimers';
import { relativeTime, safeInternalPath } from '@/features/notifications/notificationsApi';

const api = vi.hoisted(() => ({
  getServerTimers: vi.fn(),
  saveServerTimer: vi.fn(),
  updateServerTimer: vi.fn(),
}));

vi.mock('@/features/cooking/cookingApi', () => api);

const START = Date.UTC(2026, 11, 18, 10, 0, 0);

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(START);
  api.getServerTimers.mockResolvedValue([]);
  api.saveServerTimer.mockResolvedValue({});
  api.updateServerTimer.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  resetAlarmForTests();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('useCookTimers', () => {
  it('rings from the absolute end time when the page becomes visible again', async () => {
    const onRing = vi.fn();
    const { result } = renderHook(() =>
      useCookTimers({ returnPath: '/cook?dish=pho', onRing, sync: false }),
    );
    act(() => {
      result.current.start('Hầm xương', 600, 'pho');
    });
    setVisibility('hidden');
    // Tab ẩn: trình duyệt hãm setInterval nên không có nhịp nào chạy suốt 11 phút.
    vi.setSystemTime(START + 11 * 60_000);
    expect(onRing).not.toHaveBeenCalled();
    await act(async () => {
      setVisibility('visible');
      await Promise.resolve();
    });
    expect(onRing).toHaveBeenCalledTimes(1);
    expect(onRing.mock.calls[0]![0]).toMatchObject({ label: 'Hầm xương' });
    // Chỉ báo một lần dù đồng hồ tiếp tục chạy.
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(onRing).toHaveBeenCalledTimes(1);
  });

  it('does not ring early and rings again after a snooze', async () => {
    const onRing = vi.fn();
    const { result } = renderHook(() =>
      useCookTimers({ returnPath: '/cook', onRing, sync: false }),
    );
    let id = '';
    act(() => {
      id = result.current.start('Luộc gà', 60, 'ga').id;
    });
    await act(async () => {
      vi.advanceTimersByTime(59_000);
      await Promise.resolve();
    });
    expect(onRing).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(onRing).toHaveBeenCalledTimes(1);
    act(() => result.current.snooze(id, 30));
    await act(async () => {
      vi.advanceTimersByTime(31_000);
      await Promise.resolve();
    });
    expect(onRing).toHaveBeenCalledTimes(2);
  });

  it('syncs start, adjust and finish with the server', async () => {
    const { result } = renderHook(() =>
      useCookTimers({ returnPath: '/cook?dish=pho', onRing: vi.fn() }),
    );
    let id = '';
    await act(async () => {
      id = result.current.start('Ninh nước dùng', 1800, 'pho').id;
      await Promise.resolve();
    });
    expect(api.saveServerTimer).toHaveBeenCalledWith({
      id,
      label: 'Ninh nước dùng',
      recipe_slug: 'pho',
      seconds: 1800,
      return_path: '/cook?dish=pho',
    });
    expect(result.current.timers[0]?.synced).toBe(true);
    act(() => {
      result.current.adjust(id, 2);
    });
    expect(api.updateServerTimer).toHaveBeenLastCalledWith(id, 'snooze', 5);
    act(() => result.current.finish(id, 'cancel'));
    expect(api.updateServerTimer).toHaveBeenLastCalledWith(id, 'cancel');
    expect(result.current.timers).toEqual([]);
  });
});

describe('mergeServerTimers', () => {
  const local = (id: string, synced: boolean): CookTimer => ({
    id,
    label: id,
    recipeSlug: 'pho',
    startedAt: START,
    dueAt: START + 60_000,
    synced,
  });
  const remote = (id: string, dueAt: number): ServerTimer => ({
    id,
    label: id,
    recipe_slug: 'pho',
    status: 'running',
    started_at: new Date(START).toISOString(),
    due_at: new Date(dueAt).toISOString(),
  });

  it('adopts server snoozes, drops timers stopped elsewhere, keeps unsynced ones', () => {
    const merged = mergeServerTimers(
      [local('snoozed', true), local('stopped', true), local('offline', false)],
      [remote('snoozed', START + 360_000), remote('other-device', START + 120_000)],
    );
    expect(merged.map((timer) => [timer.id, timer.dueAt])).toEqual([
      ['snoozed', START + 360_000],
      ['offline', START + 60_000],
      ['other-device', START + 120_000],
    ]);
  });

  it('returns the same array when nothing changed', () => {
    const current = [local('a', true)];
    expect(mergeServerTimers(current, [remote('a', START + 60_000)])).toBe(current);
  });
});

describe('alarm sound', () => {
  it('synthesizes a gentle chime without clipping and encodes a valid WAV', () => {
    const samples = synthesizeChime();
    const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    expect(peak).toBeGreaterThan(0.6);
    expect(peak).toBeLessThanOrEqual(0.7001);
    // Lên tiếng mềm: mẫu đầu tiên gần như im lặng (không "bụp").
    expect(Math.abs(samples[0]!)).toBeLessThan(0.01);
    const wav = new DataView(encodeWav(samples));
    expect(
      String.fromCharCode(wav.getUint8(0), wav.getUint8(1), wav.getUint8(2), wav.getUint8(3)),
    ).toBe('RIFF');
    expect(wav.getUint32(40, true)).toBe(samples.length * 2);
  });
});

describe('notification helpers', () => {
  it('only opens internal paths', () => {
    expect(safeInternalPath('/planner?date=2026-12-19')).toBe('/planner?date=2026-12-19');
    expect(safeInternalPath('https://evil.test')).toBe('/');
    expect(safeInternalPath('//evil.test')).toBe('/');
  });

  it('formats relative times', () => {
    const now = Date.UTC(2026, 11, 18, 12, 0);
    expect(relativeTime(new Date(now - 30_000).toISOString(), now)).toBe('Vừa xong');
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 phút trước');
    expect(relativeTime(new Date(now - 3 * 3600_000).toISOString(), now)).toBe('3 giờ trước');
    expect(relativeTime(new Date(now - 30 * 3600_000).toISOString(), now)).toBe('Hôm qua');
  });
});
