import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Chạy public/sw.js trong sandbox với CacheStorage giả (giữ thứ tự thêm vào như trình duyệt)
 * để kiểm tra chiến lược cache ảnh: cache-first, làm mới bản cũ ở nền, dọn kiểu LRU có giới hạn.
 */
const ORIGIN = 'https://bep.test';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

class FakeCache {
  entries = new Map<string, Response>();

  match(request: Request | string) {
    const response = this.entries.get(typeof request === 'string' ? request : request.url);
    return Promise.resolve(response?.clone());
  }

  put(request: Request | string, response: Response) {
    this.entries.set(typeof request === 'string' ? request : request.url, response);
    return Promise.resolve();
  }

  delete(request: Request | string) {
    return Promise.resolve(
      this.entries.delete(typeof request === 'string' ? request : request.url),
    );
  }

  keys() {
    return Promise.resolve([...this.entries.keys()].map((url) => ({ url })));
  }
}

function basic(body: string, headers: Record<string, string> = {}) {
  const response = new Response(body, { status: 200, headers });
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
}

function loadWorker() {
  const stores = new Map<string, FakeCache>();
  const listeners = new Map<string, (event: unknown) => void>();
  const networkFetch = vi.fn<(request: Request) => Promise<Response>>();
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(), matchAll: vi.fn() },
    },
    caches: {
      open: (name: string) => {
        if (!stores.has(name)) stores.set(name, new FakeCache());
        return Promise.resolve(stores.get(name));
      },
      keys: () => Promise.resolve([...stores.keys()]),
      delete: (name: string) => Promise.resolve(stores.delete(name)),
      match: vi.fn(),
    },
    fetch: networkFetch,
    Request,
    Response,
    URL,
    Date,
    Promise,
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8'), context);

  async function request(path: string) {
    const waits: Promise<unknown>[] = [];
    let responded: Promise<Response> | undefined;
    const event = {
      request: new Request(`${ORIGIN}${path}`),
      respondWith: (promise: Promise<Response>) => {
        responded = promise;
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    };
    listeners.get('fetch')?.(event);
    const response = responded ? await responded : undefined;
    await Promise.all(waits);
    return response;
  }

  const imageCache = () => {
    if (!stores.has('bep-viet-images-v1')) stores.set('bep-viet-images-v1', new FakeCache());
    return stores.get('bep-viet-images-v1')!;
  };
  const constant = (name: string) => vm.runInContext(name, context) as number;
  return { request, imageCache, networkFetch, constant };
}

describe('service worker: cache ảnh món', () => {
  let worker: ReturnType<typeof loadWorker>;

  beforeEach(() => {
    worker = loadWorker();
    worker.networkFetch.mockImplementation(() =>
      Promise.resolve(basic('anh', { date: new Date().toUTCString() })),
    );
  });

  it('lần đầu lấy từ mạng rồi lưu; các lần sau trả ngay từ cache, không gọi mạng', async () => {
    const first = await worker.request('/images/recipes/edited/a-960.webp');
    expect(await first?.text()).toBe('anh');
    expect(worker.networkFetch).toHaveBeenCalledTimes(1);
    expect(worker.imageCache().entries.has(`${ORIGIN}/images/recipes/edited/a-960.webp`)).toBe(
      true,
    );

    const second = await worker.request('/images/recipes/edited/a-960.webp');
    expect(await second?.text()).toBe('anh');
    expect(worker.networkFetch).toHaveBeenCalledTimes(1);
  });

  it('bản lưu quá 7 ngày vẫn trả ngay và được hỏi lại máy chủ ở nền', async () => {
    const url = `${ORIGIN}/images/recipes/edited/b-960.webp`;
    const old = new Date(Date.now() - WEEK_MS - 60_000).toUTCString();
    await worker.imageCache().put(url, basic('cu', { date: old }));
    worker.networkFetch.mockResolvedValue(basic('moi', { date: new Date().toUTCString() }));

    const response = await worker.request('/images/recipes/edited/b-960.webp');
    expect(await response?.text()).toBe('cu');
    expect(worker.networkFetch).toHaveBeenCalledTimes(1);
    expect(worker.networkFetch.mock.calls[0]?.[0].cache).toBe('no-cache');
    expect(await worker.imageCache().entries.get(url)?.text()).toBe('moi');
  });

  it('không lưu ảnh quá lớn, phản hồi lỗi hoặc một phần (206)', async () => {
    const big = basic('x', { 'content-length': String(worker.constant('MAX_IMAGE_BYTES') + 1) });
    worker.networkFetch.mockResolvedValueOnce(big);
    await worker.request('/images/big.webp');
    worker.networkFetch.mockResolvedValueOnce(
      Object.defineProperty(new Response('x', { status: 206 }), 'type', { value: 'basic' }),
    );
    await worker.request('/images/partial.webp');
    worker.networkFetch.mockResolvedValueOnce(
      Object.defineProperty(new Response('x', { status: 404 }), 'type', { value: 'basic' }),
    );
    await worker.request('/images/missing.webp');
    expect(worker.imageCache().entries.size).toBe(0);
  });

  it('mất mạng và chưa có cache thì trả lỗi mạng, không ném ngoại lệ', async () => {
    worker.networkFetch.mockRejectedValue(new TypeError('offline'));
    const response = await worker.request('/images/offline.webp');
    expect(response?.type).toBe('error');
  });

  it('giữ tối đa MAX_IMAGES ảnh và bỏ ảnh cũ nhất trước', async () => {
    const max = worker.constant('MAX_IMAGES');
    for (let i = 0; i < max + 5; i += 1) await worker.request(`/images/p-${i}.webp`);
    const keys = [...worker.imageCache().entries.keys()];
    expect(keys).toHaveLength(max);
    expect(keys[0]).toBe(`${ORIGIN}/images/p-5.webp`);
    expect(keys.at(-1)).toBe(`${ORIGIN}/images/p-${max + 4}.webp`);
  });

  it('ảnh vừa xem lại ở nửa cũ của hàng được chuyển xuống cuối nên không bị dọn trước', async () => {
    const max = worker.constant('MAX_IMAGES');
    for (let i = 0; i < max; i += 1) await worker.request(`/images/p-${i}.webp`);
    // p-0 là ảnh cũ nhất; xem lại nó, rồi thêm ảnh mới làm đầy cache.
    await worker.request('/images/p-0.webp');
    await worker.request('/images/moi.webp');
    const keys = [...worker.imageCache().entries.keys()];
    expect(keys).toHaveLength(max);
    expect(keys).toContain(`${ORIGIN}/images/p-0.webp`);
    expect(keys).not.toContain(`${ORIGIN}/images/p-1.webp`);
  });

  it('không đụng tới /api (dữ liệu cá nhân luôn đi thẳng mạng)', async () => {
    expect(await worker.request('/api/favorites')).toBeUndefined();
    expect(worker.networkFetch).not.toHaveBeenCalled();
  });
});
