import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Vòng đời cập nhật của public/sw.js (cài, kích hoạt, điều hướng) chạy trong sandbox với
 * CacheStorage giả: cài thiếu tệp không được kích hoạt, mạng nghẽn không treo trang trắng,
 * phản hồi index.html của SPA không bị lưu nhầm thành tệp build.
 */
const ORIGIN = 'https://bep.test';
const INDEX = `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-new.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-new.css">
</head><body><div id="root"></div></body></html>`;

const absolute = (input: Request | string) =>
  new URL(typeof input === 'string' ? input : input.url, ORIGIN).href;

class FakeCache {
  entries = new Map<string, Response>();
  failPut = false;

  match(request: Request | string) {
    return Promise.resolve(this.entries.get(absolute(request))?.clone());
  }

  put(request: Request | string, response: Response) {
    if (this.failPut) return Promise.reject(new DOMException('full', 'QuotaExceededError'));
    this.entries.set(absolute(request), response);
    return Promise.resolve();
  }

  delete(request: Request | string) {
    return Promise.resolve(this.entries.delete(absolute(request)));
  }

  keys() {
    return Promise.resolve([...this.entries.keys()].map((url) => ({ url })));
  }
}

function basic(body: string, contentType: string, status = 200) {
  const response = new Response(body, { status, headers: { 'content-type': contentType } });
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
}

const html = (body = INDEX) => basic(body, 'text/html; charset=utf-8');

/** Máy chủ giả: trả theo đường dẫn; `null` = mất mạng, `'hang'` = treo không trả lời. */
type Route = (() => Response) | null | 'hang';

function loadWorker(routes: Record<string, Route>) {
  const stores = new Map<string, FakeCache>();
  const listeners = new Map<string, (event: unknown) => void>();
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new FakeCache());
    return stores.get(name)!;
  };
  const networkFetch = vi.fn((request: Request) => {
    const route = routes[new URL(request.url).pathname];
    if (route === 'hang') return new Promise<Response>(() => undefined);
    if (route === undefined || route === null) return Promise.reject(new TypeError('offline'));
    return Promise.resolve(route());
  });
  class WorkerRequest extends Request {
    constructor(input: Request | string, init?: RequestInit) {
      super(typeof input === 'string' ? absolute(input) : input, init);
    }
  }
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn(() => Promise.resolve()), matchAll: vi.fn() },
    },
    caches: {
      open: (name: string) => Promise.resolve(store(name)),
      keys: () => Promise.resolve([...stores.keys()]),
      delete: (name: string) => Promise.resolve(stores.delete(name)),
      match: async (request: Request | string) => {
        for (const cache of stores.values()) {
          const hit = await cache.match(request);
          if (hit) return hit;
        }
        return undefined;
      },
    },
    fetch: networkFetch,
    Request: WorkerRequest,
    Response,
    URL,
    Date,
    Promise,
    Set,
    Error,
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8'), context);
  const constant = (name: string) => vm.runInContext(name, context) as string | number;

  function lifecycle(type: 'install' | 'activate') {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)?.({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    return Promise.all(waits);
  }

  function request(path: string, mode: RequestMode = 'same-origin') {
    let responded: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    const event = {
      request: Object.defineProperty(new Request(`${ORIGIN}${path}`), 'mode', { value: mode }),
      respondWith: (promise: Promise<Response>) => {
        responded = promise;
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    };
    listeners.get('fetch')?.(event);
    return { response: responded, background: () => Promise.all(waits) };
  }

  return { stores, store, lifecycle, request, constant, networkFetch };
}

const fullSite: Record<string, Route> = {
  '/': () => html(),
  '/offline.html': () => html('<p>offline</p>'),
  '/assets/index-new.js': () => basic('console.log(1)', 'text/javascript'),
  '/assets/index-new.css': () => basic('body{}', 'text/css'),
};

afterEach(() => {
  vi.useRealTimers();
});

describe('service worker: cài đặt và kích hoạt bản mới', () => {
  it('lưu đủ index.html, trang ngoại tuyến và script/CSS mà index.html nạp', async () => {
    const worker = loadWorker(fullSite);
    await worker.lifecycle('install');
    const shell = worker.store(worker.constant('SHELL_CACHE') as string);
    expect([...shell.entries.keys()]).toEqual(
      expect.arrayContaining([
        `${ORIGIN}/`,
        `${ORIGIN}/offline.html`,
        `${ORIGIN}/assets/index-new.js`,
        `${ORIGIN}/assets/index-new.css`,
      ]),
    );
  });

  it('mất mạng giữa lúc cài: lần cài thất bại để trình duyệt giữ SW cũ', async () => {
    const worker = loadWorker({ ...fullSite, '/assets/index-new.js': null });
    await expect(worker.lifecycle('install')).rejects.toThrow();
    expect(worker.store(worker.constant('SHELL_CACHE') as string).entries.has(`${ORIGIN}/`)).toBe(
      false,
    );
  });

  it('tệp build trả về index.html (SPA fallback) cũng làm lần cài thất bại', async () => {
    const worker = loadWorker({ ...fullSite, '/assets/index-new.css': () => html() });
    await expect(worker.lifecycle('install')).rejects.toThrow();
  });

  it('hết dung lượng lúc ghi cache không chặn việc cài', async () => {
    const worker = loadWorker(fullSite);
    worker.store(worker.constant('SHELL_CACHE') as string).failPut = true;
    await expect(worker.lifecycle('install')).resolves.toBeDefined();
  });

  it('kích hoạt chỉ xoá cache theo phiên bản cũ, giữ ảnh, dữ liệu và kho món', async () => {
    const worker = loadWorker(fullSite);
    for (const name of [
      'bep-viet-shell-bv-old',
      'bep-viet-assets-bv-old',
      'bep-viet-images-v1',
      'bep-viet-data-v1',
      'bep-viet-catalog-v1',
      'other-app',
    ]) {
      worker.store(name);
    }
    await worker.lifecycle('activate');
    expect([...worker.stores.keys()].sort()).toEqual([
      'bep-viet-catalog-v1',
      'bep-viet-data-v1',
      'bep-viet-images-v1',
      'other-app',
    ]);
  });
});

describe('service worker: điều hướng', () => {
  it('mạng nghẽn: sau thời gian chờ mở app-shell đã lưu thay vì treo', async () => {
    vi.useFakeTimers();
    const worker = loadWorker(fullSite);
    await worker.lifecycle('install');
    worker.networkFetch.mockImplementation(() => new Promise<Response>(() => undefined));
    const { response } = worker.request('/recipes/pho', 'navigate');
    await vi.advanceTimersByTimeAsync(worker.constant('NAVIGATION_TIMEOUT_MS') as number);
    expect(await (await response)?.text()).toBe(INDEX);
  });

  it('chưa có bản lưu thì tiếp tục chờ mạng sau thời gian chờ', async () => {
    vi.useFakeTimers();
    let answer: (response: Response) => void = () => undefined;
    const worker = loadWorker({});
    worker.networkFetch.mockImplementation(() => new Promise<Response>((done) => (answer = done)));
    const { response } = worker.request('/', 'navigate');
    let settled = false;
    void response?.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(worker.constant('NAVIGATION_TIMEOUT_MS') as number);
    expect(settled).toBe(false);
    answer(html('<p>moi</p>'));
    expect(await (await response)?.text()).toBe('<p>moi</p>');
  });

  it('mất mạng và app-shell đã lưu thiếu script: trả trang ngoại tuyến, không trang trắng', async () => {
    const worker = loadWorker(fullSite);
    await worker.lifecycle('install');
    const shell = worker.store(worker.constant('SHELL_CACHE') as string);
    await shell.put('/', html(INDEX.replace('index-new.js', 'index-unseen.js')));
    worker.networkFetch.mockRejectedValue(new TypeError('offline'));
    const { response } = worker.request('/planner', 'navigate');
    expect(await (await response)?.text()).toBe('<p>offline</p>');
  });

  it('mất mạng và app-shell đủ tệp: mở app-shell', async () => {
    const worker = loadWorker(fullSite);
    await worker.lifecycle('install');
    worker.networkFetch.mockRejectedValue(new TypeError('offline'));
    const { response } = worker.request('/planner', 'navigate');
    expect(await (await response)?.text()).toBe(INDEX);
  });
});

describe('service worker: tệp build', () => {
  it('không lưu index.html (rewrite của SPA) thành tệp /assets', async () => {
    const worker = loadWorker({ '/assets/old-chunk.js': () => html() });
    const { response, background } = worker.request('/assets/old-chunk.js');
    expect((await response)?.headers.get('content-type')).toContain('text/html');
    await background();
    const assets = worker.store(worker.constant('ASSET_CACHE') as string);
    expect(assets.entries.size).toBe(0);
  });

  it('lỗi hết dung lượng khi lưu không làm hỏng phản hồi mạng', async () => {
    const worker = loadWorker(fullSite);
    worker.store(worker.constant('ASSET_CACHE') as string).failPut = true;
    const { response, background } = worker.request('/assets/index-new.js');
    expect(await (await response)?.text()).toBe('console.log(1)');
    await expect(background()).resolves.toBeDefined();
  });
});
