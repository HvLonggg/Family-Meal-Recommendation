/**
 * Cầu nối callback → AsyncIterable: đẩy từng đoạn chữ (onDelta của luồng trả lời) để hội thoại
 * giọng nói đọc câu đầu ngay khi nó tới.
 */
export interface TextStream {
  push: (text: string) => void;
  end: () => void;
  fail: (error: unknown) => void;
  iterable: AsyncIterable<string>;
}

export function createTextStream(): TextStream {
  const buffered: string[] = [];
  let closed = false;
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const resolve = wake;
    wake = null;
    resolve?.();
  };
  async function* read(): AsyncGenerator<string> {
    for (;;) {
      if (buffered.length) {
        yield buffered.shift()!;
        continue;
      }
      if (failure) throw failure instanceof Error ? failure : new Error('text stream failed');
      if (closed) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }
  return {
    push: (text) => {
      if (closed || !text) return;
      buffered.push(text);
      notify();
    },
    end: () => {
      closed = true;
      notify();
    },
    fail: (error) => {
      failure = error ?? new Error('stream failed');
      closed = true;
      notify();
    },
    iterable: { [Symbol.asyncIterator]: read },
  };
}
