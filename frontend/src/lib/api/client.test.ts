import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSystemStatus, resetSystemStatusForTest } from '@/features/system/systemStatus';
import { ApiError, apiRequest, SLOW_HINT_MS } from '@/lib/api/client';
import { NETWORK_ERROR_CODE, queryRetryDelay, shouldRetryQuery } from '@/lib/api/retryPolicy';

const html = (status: number, body = '<html><body>Bad Gateway</body></html>') =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html' } });

async function failure(promise: Promise<unknown>) {
  return promise.then(
    () => {
      throw new Error('expected the request to fail');
    },
    (error: unknown) => error,
  );
}

describe('apiRequest on unreliable networks', () => {
  beforeEach(() => {
    resetSystemStatusForTest();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reports a clear network error when fetch fails although the browser claims to be online', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const error = await failure(apiRequest('/favorites'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: NETWORK_ERROR_CODE });
    expect((error as ApiError).message).toContain('Không kết nối được máy chủ');
    expect(shouldRetryQuery(0, error)).toBe(true);
  });

  it('reads HTML or malformed error pages from proxies without crashing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(html(502)));
    expect(await failure(apiRequest('/recipes'))).toMatchObject({
      status: 502,
      code: 'UNEXPECTED_ERROR',
      message: expect.stringContaining('Máy chủ đang khởi động') as unknown,
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(html(413, '')));
    expect(await failure(apiRequest('/submissions', { method: 'POST', body: '{}' }))).toMatchObject(
      { status: 413, message: expect.stringContaining('quá lớn') as unknown },
    );

    // JSON nhưng không đúng dạng lỗi của API (ví dụ {"detail": ...}).
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const notFound = await failure(apiRequest('/missing'));
    expect(notFound).toMatchObject({ status: 404, fieldErrors: {} });
    expect(typeof (notFound as ApiError).message).toBe('string');
    expect((notFound as ApiError).message).not.toBe('');
  });

  it('treats an empty success body as no data and an HTML success body as an invalid response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('', { status: 200 })));
    await expect(apiRequest('/favorites/pho', { method: 'POST' })).resolves.toBeUndefined();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(html(200, '<!doctype html><html>')));
    expect(await failure(apiRequest('/recipes'))).toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('passes aborts through untouched so cancelled requests never show as errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    );
    const controller = new AbortController();
    const pending = failure(apiRequest('/recipes', { signal: controller.signal }));
    controller.abort();
    const error = await pending;
    expect((error as DOMException).name).toBe('AbortError');
    expect(error).not.toBeInstanceOf(ApiError);
    expect(getSystemStatus().kind).toBe('ok');
  });

  it('shows a "waking up" hint while a request is slow and clears it when it finishes', async () => {
    vi.useFakeTimers();
    let respond: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const pending = apiRequest('/recipes');
    await vi.advanceTimersByTimeAsync(SLOW_HINT_MS - 1);
    expect(getSystemStatus().kind).toBe('ok');
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemStatus().kind).toBe('slow');
    respond(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expect(pending).resolves.toEqual([]);
    expect(getSystemStatus().kind).toBe('ok');
  });

  it('keeps Retry-After on the error for the retry delay', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('', { status: 503, headers: { 'Retry-After': '4' } })),
    );
    const error = await failure(apiRequest('/recipes'));
    expect(error).toMatchObject({ status: 503, retryAfter: 4 });
    expect(queryRetryDelay(1, error)).toBe(4_000);
  });
});

describe('query retry policy', () => {
  const apiError = (status: number, code = 'X') => ({ status, code });

  it('retries only transient failures, at most twice', () => {
    expect(shouldRetryQuery(0, apiError(0, NETWORK_ERROR_CODE))).toBe(true);
    expect(shouldRetryQuery(1, apiError(502))).toBe(true);
    expect(shouldRetryQuery(1, apiError(504))).toBe(true);
    expect(shouldRetryQuery(2, apiError(503))).toBe(false);
    expect(shouldRetryQuery(0, apiError(500))).toBe(false);
    expect(shouldRetryQuery(0, apiError(404))).toBe(false);
    expect(shouldRetryQuery(0, apiError(503, 'OVERLOADED'))).toBe(false);
    expect(shouldRetryQuery(0, apiError(503, 'MAINTENANCE'))).toBe(false);
    expect(shouldRetryQuery(0, new SyntaxError('bad json'))).toBe(false);
  });

  it('backs off exponentially with jitter', () => {
    const error = apiError(502);
    expect(queryRetryDelay(1, error, () => 0)).toBe(1_000);
    expect(queryRetryDelay(1, error, () => 1)).toBe(2_000);
    expect(queryRetryDelay(2, error, () => 0)).toBe(2_000);
    expect(queryRetryDelay(2, error, () => 1)).toBe(4_000);
    expect(queryRetryDelay(10, error, () => 1)).toBe(15_000);
  });
});
