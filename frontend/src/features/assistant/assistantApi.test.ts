import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  STREAM_IDLE_TIMEOUT_MS,
  streamAssistantMessage,
  type ChatPayload,
} from '@/features/assistant/assistantApi';
import { resetSystemStatusForTest } from '@/features/system/systemStatus';
import { UserFacingError } from '@/lib/errors';

const payload: ChatPayload = { message: 'Tối nay ăn gì?', language: 'vi' };
const encoder = new TextEncoder();
const sse = (event: string, data: unknown) =>
  encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

/** Luồng SSE do test điều khiển: đẩy từng khối, làm đứt hoặc để treo. */
function controlledStream(signal?: AbortSignal | null) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  signal?.addEventListener('abort', () =>
    controller.error(new DOMException('aborted', 'AbortError')),
  );
  return { body, controller };
}

function stubStream() {
  const state: { controller?: ReadableStreamDefaultController<Uint8Array> } = {};
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      const { body, controller } = controlledStream(init.signal);
      state.controller = controller;
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      );
    }),
  );
  return state;
}

describe('streamAssistantMessage on a flaky connection', () => {
  beforeEach(() => {
    resetSystemStatusForTest();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the streamed text and reports an interruption when the connection drops', async () => {
    const state = stubStream();
    const deltas: string[] = [];
    const pending = streamAssistantMessage(payload, { onDelta: (text) => deltas.push(text) });
    await vi.waitFor(() => expect(state.controller).toBeDefined());
    state.controller!.enqueue(sse('start', {}));
    state.controller!.enqueue(sse('delta', { text: 'Canh chua ' }));
    await vi.waitFor(() => expect(deltas).toEqual(['Canh chua ']));
    state.controller!.error(new TypeError('network error'));
    const error = await pending.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UserFacingError);
    expect((error as Error).message).toContain('Kết nối bị gián đoạn');
    expect(deltas).toEqual(['Canh chua ']);
  });

  it('treats a stream that closes without the final answer as interrupted', async () => {
    const state = stubStream();
    const pending = streamAssistantMessage(payload, { onDelta: () => undefined });
    await vi.waitFor(() => expect(state.controller).toBeDefined());
    state.controller!.enqueue(sse('delta', { text: 'Dở dang' }));
    state.controller!.close();
    await expect(pending).rejects.toBeInstanceOf(UserFacingError);
  });

  it('gives up on a stream that goes silent instead of typing forever', async () => {
    vi.useFakeTimers();
    const state = stubStream();
    const pending = streamAssistantMessage(payload, { onDelta: () => undefined }).catch(
      (reason: unknown) => reason,
    );
    await vi.advanceTimersByTimeAsync(0);
    state.controller!.enqueue(sse('start', {}));
    await vi.advanceTimersByTimeAsync(STREAM_IDLE_TIMEOUT_MS + 1);
    const error = await pending;
    expect(error).toBeInstanceOf(UserFacingError);
    expect((error as Error).message).toContain('phản hồi quá lâu');
  });

  it('rethrows the abort when the caller cancels (closing the chat is not an error)', async () => {
    const state = stubStream();
    const controller = new AbortController();
    const pending = streamAssistantMessage(payload, {
      onDelta: () => undefined,
      signal: controller.signal,
    }).catch((reason: unknown) => reason);
    await vi.waitFor(() => expect(state.controller).toBeDefined());
    controller.abort();
    const error = await pending;
    expect(error).not.toBeInstanceOf(UserFacingError);
    expect((error as DOMException).name).toBe('AbortError');
  });
});
