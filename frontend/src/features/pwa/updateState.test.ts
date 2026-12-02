import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginUpdate, cancelUpdate, finishUpdate } from './updateState';
import { ACTIVATE_TIMEOUT_MS, activateUpdate } from './pwa';

afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('update completion', () => {
  it('reports success only once after the build changes', () => {
    beginUpdate('old');
    expect(finishUpdate('new')).toBe('success');
    expect(finishUpdate('new')).toBeNull();
  });
  it('does not claim success when the old build reloads', () => {
    beginUpdate('old');
    expect(finishUpdate('old')).toBe('failed');
  });
  it('clears cancelled and expired attempts', () => {
    beginUpdate('old');
    cancelUpdate();
    expect(finishUpdate('new')).toBeNull();
    vi.useFakeTimers();
    beginUpdate('old');
    vi.advanceTimersByTime(600001);
    expect(finishUpdate('new')).toBeNull();
  });
  it('waits for controller handover and removes its listener', async () => {
    const controller = new EventTarget();
    // jsdom không có navigator.serviceWorker: gắn tạm một EventTarget giả.
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: controller });
    const remove = vi.spyOn(controller, 'removeEventListener');
    const postMessage = vi.fn();
    const promise = activateUpdate({ postMessage } as unknown as ServiceWorker);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    controller.dispatchEvent(new Event('controllerchange'));
    await promise;
    expect(remove).toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
  it('rejects quickly when the new worker turns redundant (install failed mid-update)', async () => {
    const controller = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: controller });
    const worker = Object.assign(new EventTarget(), {
      state: 'installing',
      postMessage: vi.fn(),
    });
    const promise = activateUpdate(worker as unknown as ServiceWorker);
    worker.state = 'redundant';
    worker.dispatchEvent(new Event('statechange'));
    await expect(promise).rejects.toThrow('redundant');
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
  it('times out instead of spinning forever when no controller change arrives', async () => {
    vi.useFakeTimers();
    const controller = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: controller });
    const promise = activateUpdate({ postMessage: vi.fn() } as unknown as ServiceWorker);
    const settled = expect(promise).rejects.toThrow('timed out');
    vi.advanceTimersByTime(ACTIVATE_TIMEOUT_MS);
    await settled;
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
  it('still starts an update when session storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(() => beginUpdate('old')).not.toThrow();
  });
});
