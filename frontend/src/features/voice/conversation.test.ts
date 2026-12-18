import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  endsWithFiller,
  FILLER_SILENCE_MS,
  IDLE_TIMEOUT_MS,
  isOwnEcho,
  mergeTranscripts,
  SILENCE_MS,
  takeSentences,
  unspokenRemainder,
  VoiceConversation,
  type ConversationOptions,
  type ConversationTts,
} from '@/features/voice/conversation';
import type { RecognitionLike, RecognitionResultEvent } from '@/features/voice/recognition';
import { createTextStream } from '@/features/voice/textStream';
import type { SpeakHandle, SpeakOptions, SpeakResult } from '@/features/voice/ttsEngine';

// ------------------------------------------------------------------ bộ giả
class FakeRecognition implements RecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((event: RecognitionResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  running = false;
  results: { transcript: string; isFinal: boolean }[] = [];
  start = vi.fn(() => {
    this.running = true;
  });
  stop = vi.fn(() => {
    this.running = false;
  });
  abort = vi.fn(() => {
    this.running = false;
  });

  private emit() {
    const results = this.results.map((item) =>
      Object.assign([{ transcript: item.transcript }], { isFinal: item.isFinal }),
    );
    this.onresult?.({ resultIndex: 0, results });
  }
  /** Lời đang nói dở (kết quả tạm ở cuối danh sách). */
  interim(text: string) {
    const last = this.results.at(-1);
    if (last && !last.isFinal) last.transcript = text;
    else this.results.push({ transcript: text, isFinal: false });
    this.emit();
  }
  /** Chốt kết quả tạm cuối (hoặc thêm một kết quả cuối mới). */
  final(text: string) {
    const last = this.results.at(-1);
    if (last && !last.isFinal) Object.assign(last, { transcript: text, isFinal: true });
    else this.results.push({ transcript: text, isFinal: true });
    this.emit();
  }
  error(code: string) {
    this.onerror?.({ error: code });
  }
  end() {
    this.running = false;
    this.onend?.();
  }
}

interface FakeSpeech {
  text: string;
  options: SpeakOptions;
  finish: (result?: SpeakResult) => void;
}

function fakeTts() {
  const spoken: FakeSpeech[] = [];
  const tts: ConversationTts & { spoken: FakeSpeech[] } = {
    spoken,
    speak: vi.fn((text: string, options: SpeakOptions = {}): SpeakHandle => {
      if (options.interrupt !== false) {
        for (const item of spoken) item.finish('cancelled');
      }
      let finish: (result?: SpeakResult) => void = () => undefined;
      const done = new Promise<SpeakResult>((resolve) => {
        finish = (result = 'done') => resolve(result);
      });
      const item = { text, options, finish };
      spoken.push(item);
      return { id: `s${spoken.length}`, spokenText: text, done, cancel: () => finish('cancelled') };
    }),
    cancel: vi.fn(() => {
      for (const item of spoken) item.finish('cancelled');
    }),
  };
  return tts;
}

function setup(overrides: Partial<ConversationOptions> = {}) {
  const recognitions: FakeRecognition[] = [];
  const tts = fakeTts();
  let online = true;
  let envChange: () => void = () => undefined;
  const onUserTurn = vi.fn<ConversationOptions['onUserTurn']>(() =>
    Promise.resolve('Dạ, mình nghe rồi.'),
  );
  const conversation = new VoiceConversation(
    { language: 'vi', onUserTurn, ...overrides },
    {
      createRecognition: () => {
        const recognition = new FakeRecognition();
        recognitions.push(recognition);
        return recognition;
      },
      tts,
      isOnline: () => online,
      watchEnvironment: (onChange) => {
        envChange = onChange;
        return () => undefined;
      },
    },
  );
  return {
    conversation,
    tts,
    onUserTurn,
    recognitions,
    rec: () => recognitions.at(-1)!,
    state: () => conversation.getSnapshot().state,
    setOnline: (value: boolean, notify = true) => {
      online = value;
      if (notify) envChange();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('nhận dạng trên điện thoại (Android)', () => {
  it('kết quả tích lũy/lặp lại không bị nối thành câu lặp', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('hẹn');
    t.rec().final('hẹn giờ');
    t.rec().final('hẹn giờ 10 phút');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith('hẹn giờ 10 phút', expect.any(AbortSignal));
  });

  it('nhận diện bị ngắt khi mới có kết quả tạm: vẫn giữ phần đã nghe', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().interim('xong');
    t.rec().end();
    await vi.advanceTimersByTimeAsync(200);
    t.rec().final('rồi qua bước tiếp');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith('xong rồi qua bước tiếp', expect.any(AbortSignal));
  });

  it('tiếng loa vọng lại ngay sau khi nói xong không thành lượt mới', async () => {
    const t = setup();
    t.onUserTurn.mockResolvedValueOnce('Bước 2: phi thơm hành tím rồi cho cà chua vào xào.');
    t.conversation.start();
    t.rec().final('đọc bước hai');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    t.tts.spoken[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('listening');
    t.rec().final('cho cà chua vào xào');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledTimes(1);
    // Người dùng nói câu khác thì vẫn nghe bình thường.
    t.rec().final('xong rồi');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenLastCalledWith('xong rồi', expect.any(AbortSignal));
  });

  it('mergeTranscripts / isOwnEcho', () => {
    expect(mergeTranscripts(['hẹn', 'hẹn giờ', 'hẹn giờ 10 phút'])).toBe('hẹn giờ 10 phút');
    expect(mergeTranscripts(['cho mình hỏi', 'món canh chua'])).toBe('cho mình hỏi món canh chua');
    expect(mergeTranscripts(['xong rồi', 'rồi'])).toBe('xong rồi');
    expect(isOwnEcho('cho cà chua vào xào', 'Bước 2: cho cà chua vào xào.')).toBe(true);
    // Câu ngắn trùng lời gợi ý ("xong rồi") là người dùng trả lời, không phải tiếng vọng.
    expect(isOwnEcho('xong rồi', 'Xong thì nói "xong rồi" nhé.')).toBe(false);
  });
});

describe('lượt nói và quãng im lặng', () => {
  it('chỉ chốt lượt sau kết quả cuối + quãng im lặng, rồi nghĩ → nói → nghe lại', async () => {
    const t = setup();
    t.conversation.start();
    expect(t.state()).toBe('listening');
    expect(t.rec()).toMatchObject({ continuous: true, interimResults: true, lang: 'vi-VN' });

    t.rec().interim('tối nay');
    expect(t.conversation.getSnapshot().interimTranscript).toBe('tối nay');
    t.rec().final('tối nay ăn gì');
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 100);
    expect(t.onUserTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(t.onUserTurn).toHaveBeenCalledWith('tối nay ăn gì', expect.any(AbortSignal));
    expect(t.conversation.getSnapshot().lastUserText).toBe('tối nay ăn gì');

    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('speaking');
    expect(t.tts.spoken[0]!.text).toBe('Dạ, mình nghe rồi.');
    expect(t.conversation.getSnapshot().lastReply).toBe('Dạ, mình nghe rồi.');
    t.tts.spoken[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('listening');
    expect(t.conversation.getSnapshot().interimTranscript).toBe('');
  });

  it('không cắt lời khi người dùng còn đang nói (kết quả tạm mới huỷ hẹn giờ)', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('cho mình hỏi');
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 200);
    t.rec().interim('món canh');
    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    expect(t.onUserTurn).not.toHaveBeenCalled();
    t.rec().final('món canh chua nấu sao');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith(
      'cho mình hỏi món canh chua nấu sao',
      expect.any(AbortSignal),
    );
  });

  it('câu dừng ở từ nối ("và", "ừm") chờ lâu hơn', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('mình có thịt bò và');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 100);
    expect(t.onUserTurn).not.toHaveBeenCalled();
    t.rec().final('cà chua');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith(
      'mình có thịt bò và cà chua',
      expect.any(AbortSignal),
    );
  });

  it('từ nối cuối cùng vẫn chốt sau quãng chờ dài', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('ừm để mình nghĩ ừm');
    await vi.advanceTimersByTimeAsync(FILLER_SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledTimes(1);
  });

  it('chỉ có kết quả tạm (Safari) vẫn chốt sau quãng im lặng dài', async () => {
    const t = setup({ interimSilenceMs: 2000 });
    t.conversation.start();
    t.rec().interim('nấu phở thế nào');
    await vi.advanceTimersByTimeAsync(2010);
    expect(t.onUserTurn).toHaveBeenCalledWith('nấu phở thế nào', expect.any(AbortSignal));
  });

  it('nhận diện tự dừng giữa chừng: giữ lời đã chốt sang phiên mới', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('gợi ý món');
    t.rec().end();
    await vi.advanceTimersByTimeAsync(200);
    expect(t.recognitions).toHaveLength(2);
    t.rec().final('cho bốn người');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith('gợi ý món cho bốn người', expect.any(AbortSignal));
  });

  it('commandsFirst xử lý tại chỗ thì không gửi lượt', async () => {
    const commandsFirst = vi.fn((text: string) => text.includes('bước tiếp'));
    const t = setup({ commandsFirst });
    t.conversation.start();
    t.rec().final('bước tiếp theo');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(commandsFirst).toHaveBeenCalledWith('bước tiếp theo');
    expect(t.onUserTurn).not.toHaveBeenCalled();
    expect(t.state()).toBe('listening');
    // Lượt sau không lặp lại lời cũ.
    t.rec().final('món này cay không');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).toHaveBeenCalledWith('món này cay không', expect.any(AbortSignal));
  });

  it('onUserTurn trả null: quay lại nghe, không nói gì', async () => {
    const t = setup({ onUserTurn: () => Promise.resolve(null) });
    t.conversation.start();
    t.rec().final('ừ');
    await vi.advanceTimersByTimeAsync(FILLER_SILENCE_MS + 10);
    expect(t.state()).toBe('listening');
    expect(t.tts.spoken).toHaveLength(0);
  });

  it('lượt hỏi lỗi: báo turnFailed và nghe tiếp', async () => {
    const t = setup({ onUserTurn: () => Promise.reject(new Error('boom')) });
    t.conversation.start();
    t.rec().final('món gì ngon');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.conversation.getSnapshot().turnFailed).toBe(true);
    expect(t.state()).toBe('listening');
  });
});

describe('ngắt lời và chống vọng tiếng', () => {
  async function speaking(t: ReturnType<typeof setup>) {
    t.conversation.start();
    t.rec().final('kể mình nghe cách nấu');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.state()).toBe('speaking');
  }

  it('tiếng của chính mình lọt vào micro bị bỏ qua', async () => {
    const t = setup({
      onUserTurn: () =>
        Promise.resolve('Bạn rửa sạch xương rồi chần qua nước sôi. Đừng dừng tay khi khuấy.'),
    });
    await speaking(t);
    t.rec().interim('bạn rửa sạch xương rồi chần qua nước sôi');
    t.rec().final('đừng dừng tay khi khuấy');
    expect(t.tts.cancel).not.toHaveBeenCalled();
    expect(t.state()).toBe('speaking');
    expect(t.tts.spoken).toHaveLength(1);
  });

  it('người dùng nói "dừng lại": im ngay và nghe', async () => {
    const t = setup({
      onUserTurn: () => Promise.resolve('Bạn rửa sạch xương rồi chần qua nước sôi.'),
    });
    await speaking(t);
    t.rec().interim('chần qua nước dừng lại');
    expect(t.tts.cancel).toHaveBeenCalled();
    expect(t.state()).toBe('listening');
    // Lời ngắt không bị gửi thành lượt hỏi mới; lượt sau chỉ chứa lời mới.
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.tts.spoken).toHaveLength(1);
    t.rec().final('chần qua nước dừng lại');
    t.rec().final('vậy nấu bao lâu');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.conversation.getSnapshot().lastUserText).toBe('vậy nấu bao lâu');
  });

  it('nói "thôi" khi đang nghĩ: hủy lượt', async () => {
    let signal: AbortSignal | undefined;
    const t = setup({
      onUserTurn: (_text, turnSignal) => {
        signal = turnSignal;
        return new Promise<string>(() => undefined);
      },
    });
    t.conversation.start();
    t.rec().final('món gì ngon');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.state()).toBe('thinking');
    t.rec().final('thôi');
    expect(signal?.aborted).toBe(true);
    expect(t.state()).toBe('listening');
  });

  it('bargeIn: false — tắt micro khi đang nói, nói xong mới nghe', async () => {
    const t = setup({ bargeIn: false });
    await speaking(t);
    expect(t.recognitions[0]!.abort).toHaveBeenCalled();
    const count = t.recognitions.length;
    t.tts.spoken[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('listening');
    expect(t.recognitions.length).toBe(count + 1);
  });

  it('interrupt() dừng nói và nghe ngay', async () => {
    const t = setup();
    await speaking(t);
    t.conversation.interrupt();
    expect(t.tts.cancel).toHaveBeenCalled();
    expect(t.state()).toBe('listening');
  });
});

describe('câu trả lời dạng luồng', () => {
  it('đọc câu đầu ngay khi tới, không chờ hết luồng', async () => {
    const stream = createTextStream();
    const t = setup({ onUserTurn: () => stream.iterable });
    t.conversation.start();
    t.rec().final('gợi ý món tối');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.state()).toBe('thinking');
    stream.push('Tối nay nấu canh');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.tts.spoken).toHaveLength(0);
    stream.push(' chua nhé. Thêm');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('speaking');
    expect(t.tts.spoken.map((s) => s.text)).toEqual(['Tối nay nấu canh chua nhé.']);
    stream.push(' món rau luộc.');
    stream.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.tts.spoken.map((s) => [s.text, s.options.interrupt])).toEqual([
      ['Tối nay nấu canh chua nhé.', true],
      ['Thêm món rau luộc.', false],
    ]);
    t.tts.spoken[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('speaking');
    t.tts.spoken[1]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state()).toBe('listening');
    expect(t.conversation.getSnapshot().lastReply).toBe(
      'Tối nay nấu canh chua nhé. Thêm món rau luộc.',
    );
  });

  it('có bản cuối (done): chỉ đọc phần chưa đọc của bản cuối', async () => {
    const stream = createTextStream();
    let resolveFinal: (text: string) => void = () => undefined;
    const final = new Promise<string>((resolve) => {
      resolveFinal = resolve;
    });
    const t = setup({ onUserTurn: () => ({ deltas: stream.iterable, final }) });
    t.conversation.start();
    t.rec().final('gợi ý món');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    stream.push('Bạn thử **phở bò** nhé [1]. Món này');
    stream.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.tts.spoken.map((s) => s.text)).toEqual(['Bạn thử **phở bò** nhé [1].']);
    resolveFinal('Bạn thử phở bò nhé. Món này nấu mất khoảng 3 tiếng.');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.tts.spoken.map((s) => s.text)).toEqual([
      'Bạn thử **phở bò** nhé [1].',
      'Món này nấu mất khoảng 3 tiếng.',
    ]);
    expect(t.conversation.getSnapshot().lastReply).toBe(
      'Bạn thử phở bò nhé. Món này nấu mất khoảng 3 tiếng.',
    );
  });

  it('ngắt lời giữa luồng: không đọc tiếp phần còn lại', async () => {
    const stream = createTextStream();
    const t = setup({ onUserTurn: () => stream.iterable });
    t.conversation.start();
    t.rec().final('kể chuyện');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    stream.push('Ngày xửa ngày xưa. ');
    await vi.advanceTimersByTimeAsync(0);
    t.rec().final('dừng lại');
    stream.push('Có một chú rồng. ');
    stream.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.tts.spoken.map((s) => s.text)).toEqual(['Ngày xửa ngày xưa.']);
    expect(t.state()).toBe('listening');
  });
});

describe('phục hồi, tiết kiệm pin, quyền micro, ngoại tuyến', () => {
  it('lỗi no-speech/aborted/network: khởi động lại, giãn cách dần', async () => {
    const t = setup();
    t.conversation.start();
    // Chrome báo no-speech sau ~8 giây im lặng: bình thường, khởi động lại ngay.
    await vi.advanceTimersByTimeAsync(8000);
    t.rec().error('no-speech');
    t.rec().end();
    await vi.advanceTimersByTimeAsync(160);
    expect(t.recognitions).toHaveLength(2);
    t.rec().error('network');
    t.rec().end();
    await vi.advanceTimersByTimeAsync(160);
    expect(t.recognitions).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.recognitions).toHaveLength(3);
    // Có kết quả lại: xóa bộ đếm lỗi.
    t.rec().interim('a');
    t.rec().end();
    await vi.advanceTimersByTimeAsync(160);
    expect(t.recognitions).toHaveLength(4);
  });

  it('lỗi liên tục quá nhiều: tạm dừng', async () => {
    const t = setup();
    t.conversation.start();
    for (let index = 0; index < 12; index += 1) {
      t.rec().error('network');
      t.rec().end();
      await vi.advanceTimersByTimeAsync(6000);
    }
    expect(t.state()).toBe('paused');
  });

  it('im lặng lâu: tạm dừng nghe cho đỡ pin, resume() nghe lại', async () => {
    const t = setup();
    t.conversation.start();
    await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS + 10);
    expect(t.state()).toBe('paused');
    expect(t.rec().abort).toHaveBeenCalled();
    t.conversation.resume();
    expect(t.state()).toBe('listening');
  });

  it('micro bị chặn → blocked kèm lý do', () => {
    const t = setup();
    t.conversation.start();
    t.rec().error('not-allowed');
    expect(t.conversation.getSnapshot()).toMatchObject({
      state: 'blocked',
      blockedReason: 'permission',
    });
  });

  it('không có micro → blocked no-microphone', () => {
    const t = setup();
    t.conversation.start();
    t.rec().error('audio-capture');
    expect(t.conversation.getSnapshot().blockedReason).toBe('no-microphone');
  });

  it('ngoại tuyến: không gửi lượt, báo offline; có mạng lại thì nghe tiếp', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('món gì ngon');
    t.setOnline(false);
    expect(t.state()).toBe('offline');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).not.toHaveBeenCalled();
    t.setOnline(true);
    expect(t.state()).toBe('listening');
  });

  it('mất mạng đúng lúc chốt lượt: offline, không gửi', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('món gì ngon');
    // Mất mạng mà trình duyệt chưa phát sự kiện offline.
    t.setOnline(false, false);
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).not.toHaveBeenCalled();
    expect(t.state()).toBe('offline');
  });

  it('stop() tắt hết, trạng thái idle', async () => {
    const t = setup();
    t.conversation.start();
    t.rec().final('xin chào');
    t.conversation.stop();
    expect(t.state()).toBe('idle');
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    expect(t.onUserTurn).not.toHaveBeenCalled();
  });

  it('speak() ngoài lượt: nói rồi tự nghe', async () => {
    const t = setup();
    t.conversation.start();
    const done = t.conversation.speak('Bước hai: phi thơm hành.');
    expect(t.state()).toBe('speaking');
    t.tts.spoken[0]!.finish();
    await expect(done).resolves.toBe('done');
    expect(t.state()).toBe('listening');
  });
});

describe('tiện ích', () => {
  it('endsWithFiller', () => {
    expect(endsWithFiller('mình có thịt và')).toBe(true);
    expect(endsWithFiller('ừm')).toBe(true);
    expect(endsWithFiller('nấu xong rồi')).toBe(false);
    expect(endsWithFiller('cho thêm hành rồi')).toBe(true);
    expect(endsWithFiller('món này ngon')).toBe(false);
    expect(endsWithFiller('I want beef and')).toBe(true);
  });

  it('takeSentences', () => {
    expect(takeSentences('Một. Hai', false)).toEqual({ ready: ['Một.'], rest: ' Hai' });
    expect(takeSentences('Giá 1.5 kg', false)).toEqual({ ready: [], rest: 'Giá 1.5 kg' });
    const long = `${'Hôm nay trời lạnh, '.repeat(6)}ăn lẩu`;
    expect(takeSentences(long, true).ready).toHaveLength(1);
  });

  it('unspokenRemainder', () => {
    expect(unspokenRemainder('Một hai. Ba bốn.', 'Một hai.')).toBe('Ba bốn.');
    expect(unspokenRemainder('Một hai. Ba bốn.', 'Một hai. Ba bốn.')).toBe('');
    expect(unspokenRemainder('**Một** hai [1]. Ba.', 'Một hai.')).toBe('Ba.');
    expect(unspokenRemainder('Khác hẳn.', 'Một hai.')).toBe('Khác hẳn.');
    expect(unspokenRemainder('Món này, nấu lâu.', 'Món này,')).toBe('nấu lâu.');
  });
});
