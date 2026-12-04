import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api/client';
import { pickBrowserVoice, voiceTuning } from '@/features/voice/browserVoices';
import type { TtsRequest, VoiceStatus } from '@/features/voice/ttsApi';
import { TtsEngine, type TtsEngineDeps } from '@/features/voice/ttsEngine';

// ------------------------------------------------------------------ bộ giả
class FakeAudio extends EventTarget {
  src = '';
  paused = true;
  muted = false;
  preload = '';
  duration = NaN;
  playError: Error | null = null;
  played: string[] = [];
  play() {
    if (this.playError) return Promise.reject(this.playError);
    this.paused = false;
    this.played.push(this.src);
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  finish() {
    this.paused = true;
    this.dispatchEvent(new Event('ended'));
  }
}

class FakeUtterance {
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onboundary: ((event: { name?: string; charIndex: number; charLength?: number }) => void) | null =
    null;
  constructor(public text: string) {}
}

function voice(name: string, lang: string, extra: Partial<SpeechSynthesisVoice> = {}) {
  return { name, lang, default: false, localService: true, voiceURI: name, ...extra };
}

class FakeSynth extends EventTarget {
  spoken: FakeUtterance[] = [];
  speaking = false;
  pending = false;
  paused = false;
  cancels = 0;
  constructor(public voices: SpeechSynthesisVoice[] = []) {
    super();
  }
  getVoices() {
    return this.voices;
  }
  speak(utterance: FakeUtterance) {
    if (!utterance.text.trim()) return;
    this.spoken.push(utterance);
    this.speaking = true;
  }
  cancel() {
    this.cancels += 1;
    this.speaking = false;
  }
  resume() {
    this.paused = false;
  }
  /** Đọc xong câu cuối cùng đã nhận. */
  finishLast() {
    this.speaking = false;
    this.spoken.at(-1)?.onend?.();
  }
}

const NEURAL: VoiceStatus = { tts: 'neural', voices: { vi: 'vi-neural' }, max_chars: 300 };

function setup(
  options: {
    status?: VoiceStatus | Error;
    fetchAudio?: (request: TtsRequest) => Promise<Blob>;
    voices?: SpeechSynthesisVoice[];
    online?: boolean;
    cacheSize?: number;
  } = {},
) {
  let now = 1_000_000;
  const audio = new FakeAudio();
  const synth = new FakeSynth(
    options.voices ?? [
      voice('Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)', 'vi-VN'),
      voice('Google US English', 'en-US'),
    ],
  );
  const requests: TtsRequest[] = [];
  let urlCount = 0;
  const revoked: string[] = [];
  const getStatus = vi.fn(() =>
    options.status instanceof Error
      ? Promise.reject(options.status)
      : Promise.resolve(options.status ?? NEURAL),
  );
  const deps: TtsEngineDeps = {
    getStatus,
    fetchAudio: (request) => {
      requests.push(request);
      return options.fetchAudio
        ? options.fetchAudio(request)
        : Promise.resolve(new Blob(['RIFF'], { type: 'audio/wav' }));
    },
    synth: synth as unknown as SpeechSynthesis,
    Utterance: FakeUtterance as unknown as typeof SpeechSynthesisUtterance,
    createAudio: () => audio as unknown as HTMLAudioElement,
    createObjectUrl: () => `blob:${(urlCount += 1)}`,
    revokeObjectUrl: (url) => revoked.push(url),
    isOnline: () => options.online ?? true,
    now: () => now,
    voicesWaitMs: 10,
    cacheSize: options.cacheSize,
  };
  const engine = new TtsEngine(deps);
  return {
    engine,
    audio,
    synth,
    requests,
    revoked,
    getStatus,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TtsEngine — giọng neural', () => {
  it('đọc từng đoạn qua một thẻ audio, tải trước đoạn kế tiếp', async () => {
    const { engine, audio, requests } = setup();
    const states: string[] = [];
    engine.subscribe(() => states.push(engine.getState().status));
    const handle = engine.speak(
      'Mình bắt đầu nhé. Rửa sạch 200g thịt rồi để ráo. Thái miếng vừa ăn, ướp với nước mắm, đường và tiêu trong mười lăm phút cho ngấm đều. Sau đó bắc chảo lên bếp, để lửa vừa và cho một chút dầu ăn vào chảo.',
      { language: 'vi', id: 'msg-1' },
    );
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    expect(requests[0]).toEqual({ text: 'Mình bắt đầu nhé.', language: 'vi', style: 'warm' });
    // Đang đọc đoạn 1 thì đã tải trước đoạn 2 (và 3).
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests[1]!.text).toContain('hai trăm gam');
    expect(engine.getState()).toMatchObject({
      status: 'speaking',
      utteranceId: 'msg-1',
      backend: 'neural',
    });
    const fetchedBefore = requests.length;
    audio.finish();
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    // Đoạn 2 lấy từ bộ nhớ đệm, không tải lại.
    expect(requests.slice(fetchedBefore).map((r) => r.text)).not.toContain(requests[1]!.text);
    while (engine.getState().status === 'speaking') {
      const count = audio.played.length;
      audio.finish();
      await vi.waitFor(() =>
        expect(audio.played.length > count || engine.getState().status === 'idle').toBe(true),
      );
    }
    await expect(handle.done).resolves.toBe('done');
    expect(states.at(-1)).toBe('idle');
  });

  it('cùng một câu đọc lại dùng âm thanh đã lưu', async () => {
    const { engine, audio, requests } = setup();
    engine.speak('Xin chào.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    audio.finish();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    engine.speak('Xin chào.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    expect(requests).toHaveLength(1);
    expect(audio.played[1]).toBe(audio.played[0]);
  });

  it('bộ nhớ đệm LRU thu hồi URL cũ', async () => {
    const { engine, audio, revoked } = setup({ cacheSize: 2 });
    for (const text of ['Một.', 'Hai.', 'Ba.']) {
      engine.speak(text);
      await vi.waitFor(() => expect(engine.getState().status).toBe('speaking'));
      await vi.waitFor(() => expect(audio.paused).toBe(false));
      audio.finish();
      await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    }
    expect(revoked).toEqual(['blob:1']);
  });

  it('cancel() dừng ngay, xóa hàng đợi, báo cancelled', async () => {
    const { engine, audio, synth } = setup();
    const first = engine.speak('Câu thứ nhất. Câu thứ hai.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    engine.cancel();
    expect(audio.paused).toBe(true);
    expect(engine.getState().status).toBe('idle');
    await expect(first.done).resolves.toBe('cancelled');
    expect(synth.spoken).toHaveLength(0);
  });

  it('interrupt: false xếp hàng sau lời đang đọc', async () => {
    const { engine, audio, requests } = setup();
    const first = engine.speak('Câu một.');
    const second = engine.speak('Câu hai.', { interrupt: false });
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    audio.finish();
    await expect(first.done).resolves.toBe('done');
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    audio.finish();
    await expect(second.done).resolves.toBe('done');
    expect(requests.map((r) => r.text)).toEqual(['Câu một.', 'Câu hai.']);
  });

  it('một lời mới (interrupt mặc định) cắt lời cũ — không bao giờ hai giọng', async () => {
    const { engine, audio } = setup();
    const first = engine.speak('Câu cũ rất dài.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    const second = engine.speak('Câu mới.');
    await expect(first.done).resolves.toBe('cancelled');
    await vi.waitFor(() => expect(audio.played).toHaveLength(2));
    audio.finish();
    await expect(second.done).resolves.toBe('done');
  });

  it('chia đoạn dài hơn max_chars của máy chủ', async () => {
    const { engine, audio, requests } = setup({
      status: { tts: 'neural', voices: {}, max_chars: 40 },
    });
    engine.preload();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    await Promise.resolve();
    engine.speak('Một hai ba bốn năm sáu bảy tám chín mười, mười một mười hai mười ba mười bốn.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    for (const request of requests) expect(request.text.length).toBeLessThanOrEqual(40);
  });

  it('từ tiếng Anh trong câu tiếng Việt gửi đi với language en', async () => {
    const { engine, audio, requests } = setup();
    engine.speak('Làm nóng air fryer ở 180°C.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
    await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(3));
    expect(requests.map((r) => [r.language, r.text])).toEqual([
      ['vi', 'Làm nóng'],
      ['en', 'air fryer'],
      ['vi', 'ở một trăm tám mươi độ C.'],
    ]);
  });
});

describe('TtsEngine — dự phòng giọng trình duyệt', () => {
  it('503 TTS_UNAVAILABLE: đọc bằng giọng trình duyệt và giữ như vậy trong 10 phút', async () => {
    const unavailable = new ApiError(503, {
      code: 'TTS_UNAVAILABLE',
      message: 'unavailable',
      field_errors: {},
      trace_id: '',
    });
    const { engine, synth, requests, advance, getStatus } = setup({
      fetchAudio: () => Promise.reject(unavailable),
    });
    const first = engine.speak('Xin chào bạn.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(engine.getState().backend).toBe('browser');
    synth.finishLast();
    await expect(first.done).resolves.toBe('done');

    engine.speak('Câu tiếp theo.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(2));
    expect(requests).toHaveLength(1);
    synth.finishLast();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));

    // Sau 10 phút: kiểm tra lại trạng thái và thử giọng neural.
    advance(10 * 60_000 + 1);
    engine.speak('Thử lại nhé.');
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('máy chủ báo unavailable: không bao giờ gọi /voice/tts', async () => {
    const { engine, synth, requests } = setup({
      status: { tts: 'unavailable', voices: {}, max_chars: 0 },
    });
    engine.speak('Chào bạn.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(requests).toHaveLength(0);
  });

  it('ngoại tuyến: đọc bằng giọng trình duyệt', async () => {
    const { engine, synth, requests, getStatus } = setup({ online: false });
    engine.speak('Chào bạn.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(requests).toHaveLength(0);
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('trình duyệt chặn tự phát âm thanh: đọc bằng giọng trình duyệt tới khi mở khóa', async () => {
    const { engine, audio, synth } = setup();
    audio.playError = Object.assign(new Error('blocked'), { name: 'NotAllowedError' });
    engine.speak('Chào bạn.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    synth.finishLast();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    audio.playError = null;
    engine.unlock();
    await vi.waitFor(() => expect(audio.paused).toBe(true));
    engine.speak('Lần này được rồi.');
    await vi.waitFor(() => expect(engine.getState().backend).toBe('neural'));
  });

  it('chọn giọng Natural cho tiếng Việt, giọng Anh cho từ tiếng Anh', async () => {
    const { engine, synth } = setup({ status: { tts: 'unavailable', voices: {}, max_chars: 0 } });
    engine.speak('Cho bơ vào air fryer.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(synth.spoken[0]!.voice?.name).toContain('HoaiMy');
    expect(synth.spoken[0]!.lang).toBe('vi-VN');
    synth.finishLast();
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(2));
    expect(synth.spoken[1]!.text).toBe('air fryer.');
    expect(synth.spoken[1]!.voice?.name).toBe('Google US English');
  });

  it('không có giọng Việt: không gán giọng sai ngôn ngữ, chỉ đặt lang', async () => {
    const { engine, synth } = setup({
      status: { tts: 'unavailable', voices: {}, max_chars: 0 },
      voices: [voice('Samantha', 'en-US')],
    });
    engine.speak('Canh chua cá lóc.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(synth.spoken[0]!.voice).toBeNull();
    expect(synth.spoken[0]!.lang).toBe('vi-VN');
  });

  it('không có giọng Anh: từ tiếng Anh đọc bằng giọng Việt của câu', async () => {
    const { engine, synth } = setup({
      status: { tts: 'unavailable', voices: {}, max_chars: 0 },
      voices: [voice('Linh', 'vi-VN')],
    });
    engine.speak('Dùng air fryer.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    synth.finishLast();
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(2));
    expect(synth.spoken[1]!.voice?.name).toBe('Linh');
  });

  it('báo vị trí từ cho khẩu hình (onStart/onWord)', async () => {
    const { engine, synth } = setup({ status: { tts: 'unavailable', voices: {}, max_chars: 0 } });
    const onStart = vi.fn();
    const onWord = vi.fn();
    engine.speak('Rửa sạch rau. Thái nhỏ hành.', { onStart, onWord });
    expect(onStart).toHaveBeenCalledWith('Rửa sạch rau. Thái nhỏ hành.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(onWord).toHaveBeenLastCalledWith(0, 0);
    synth.spoken[0]!.onboundary?.({ name: 'word', charIndex: 4, charLength: 4 });
    expect(onWord).toHaveBeenLastCalledWith(4, 4);
  });

  it('chốt an toàn khi trình duyệt quên phát sự kiện end', async () => {
    vi.useFakeTimers();
    const { engine, synth } = setup({ status: { tts: 'unavailable', voices: {}, max_chars: 0 } });
    const handle = engine.speak('Chào.');
    await vi.advanceTimersByTimeAsync(2000);
    expect(synth.spoken).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(handle.done).resolves.toBe('done');
  });
});

describe('pickBrowserVoice', () => {
  const voices = [
    voice('Microsoft An - Vietnamese (Vietnam)', 'vi-VN'),
    voice('Google tiếng Việt', 'vi-VN'),
    voice('Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)', 'vi-VN'),
    voice('Linh', 'vi-VN'),
    voice('Albert', 'en-US'),
    voice('Samantha', 'en-US'),
    voice('Google US English', 'en-US'),
    voice('Microsoft Aria Online (Natural) - English (United States)', 'en-US'),
    voice('Google Deutsch', 'de-DE'),
  ] as SpeechSynthesisVoice[];

  it('ưu tiên giọng Natural/Online', () => {
    expect(pickBrowserVoice(voices, 'vi')?.name).toContain('HoaiMy');
    expect(pickBrowserVoice(voices, 'en')?.name).toContain('Aria');
  });

  it('không có Natural: Google tiếng Việt, rồi Linh (iOS)', () => {
    const noNatural = voices.filter((item) => !item.name.includes('Natural'));
    expect(pickBrowserVoice(noNatural, 'vi')?.name).toBe('Google tiếng Việt');
    expect(pickBrowserVoice(noNatural, 'en')?.name).toBe('Google US English');
    const ios = [voice('Linh', 'vi-VN'), voice('Albert', 'en-US'), voice('Samantha', 'en-US')];
    expect(pickBrowserVoice(ios as SpeechSynthesisVoice[], 'vi')?.name).toBe('Linh');
    expect(pickBrowserVoice(ios as SpeechSynthesisVoice[], 'en')?.name).toBe('Samantha');
  });

  it('không bao giờ trả về giọng khác ngôn ngữ', () => {
    expect(pickBrowserVoice([voice('Samantha', 'en-US')] as SpeechSynthesisVoice[], 'vi')).toBe(
      null,
    );
    expect(pickBrowserVoice([voice('Linh', 'vi_VN')] as SpeechSynthesisVoice[], 'vi')?.name).toBe(
      'Linh',
    );
  });

  it('tốc độ/cao độ ấm, tự nhiên', () => {
    const google = voice('Google tiếng Việt', 'vi-VN');
    expect(voiceTuning(google, 'vi', 'warm').rate).toBeLessThan(1);
    expect(voiceTuning(null, 'en', 'calm').rate).toBeLessThan(voiceTuning(null, 'en', 'warm').rate);
  });
});

describe('TtsEngine — lỗi từ /voice/tts', () => {
  const apiError = (status: number, code: string, retryAfter?: number) =>
    Object.assign(new ApiError(status, { code, message: code, field_errors: {}, trace_id: '' }), {
      retryAfter,
    });

  it('429 TTS_RATE_LIMITED: nghỉ theo Retry-After rồi thử lại giọng neural', async () => {
    let fail = true;
    const { engine, synth, requests, advance } = setup({
      fetchAudio: () =>
        fail
          ? Promise.reject(apiError(429, 'TTS_RATE_LIMITED', 5))
          : Promise.resolve(new Blob(['RIFF'], { type: 'audio/wav' })),
    });
    engine.speak('Chào bạn.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    synth.finishLast();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    fail = false;
    advance(4000);
    engine.speak('Câu hai.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(2));
    expect(requests).toHaveLength(1);
    synth.finishLast();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    advance(2000);
    engine.speak('Câu ba.');
    await vi.waitFor(() => expect(engine.getState().backend).toBe('neural'));
  });

  it('422 (đoạn không hợp lệ): chỉ đoạn đó dùng giọng trình duyệt', async () => {
    const { engine, synth, audio } = setup({
      fetchAudio: (request) =>
        request.text.startsWith('Hỏng')
          ? Promise.reject(apiError(422, 'VALIDATION_ERROR'))
          : Promise.resolve(new Blob(['RIFF'], { type: 'audio/wav' })),
    });
    engine.speak('Hỏng câu này.');
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    synth.finishLast();
    await vi.waitFor(() => expect(engine.getState().status).toBe('idle'));
    engine.speak('Câu tốt.');
    await vi.waitFor(() => expect(audio.played).toHaveLength(1));
  });
});
