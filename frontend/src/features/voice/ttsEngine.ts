import { ApiError, isAbortError } from '@/lib/api/client';
import { isOffline } from '@/features/system/networkToastStore';
import { pickBrowserVoice, voiceTuning } from '@/features/voice/browserVoices';
import {
  prepareSpeech,
  splitIntoSpeechChunks,
  type SpeechPiece,
  type VoiceLanguage,
} from '@/features/voice/textNormalize';
import {
  fetchSpeechAudio,
  getVoiceStatus,
  type TtsRequest,
  type TtsStyle,
  type VoiceStatus,
} from '@/features/voice/ttsApi';

/**
 * Bộ đọc dùng chung (không phụ thuộc React): một hàng đợi các đoạn ngắn, đọc bằng giọng neural của
 * máy chủ (tải trước 1–2 đoạn kế tiếp, phát qua MỘT thẻ <audio> dùng lại) và tự chuyển sang giọng
 * của trình duyệt khi máy chủ không có giọng, quá tải hay mất mạng. Không bao giờ hai giọng cùng lúc.
 */
export type TtsBackend = 'neural' | 'browser';

export interface TtsState {
  status: 'idle' | 'speaking';
  /** Đoạn đang đọc (đã chuẩn hóa). */
  piece: SpeechPiece | null;
  /** `id` của lời đang đọc (tin nhắn đang đọc to…). */
  utteranceId: string | null;
  backend: TtsBackend | null;
}

export interface SpeakOptions {
  language?: VoiceLanguage;
  style?: TtsStyle;
  /** Mặc định true: dừng mọi lời đang đọc/đang chờ. false: xếp hàng sau (đọc câu trả lời đang stream). */
  interrupt?: boolean;
  /** Định danh lời đọc (hiện ở `state.utteranceId`). */
  id?: string;
  /** Gọi một lần, kèm toàn bộ văn bản sẽ đọc (các đoạn nối bằng dấu cách) — để dựng khẩu hình. */
  onStart?: (spokenText: string) => void;
  /** Đầu mỗi từ/đoạn: `length` 0 = bắt đầu một đoạn; `charIndex` vị trí trong văn bản ở onStart. */
  onWord?: (length: number, charIndex: number) => void;
}

export type SpeakResult = 'done' | 'cancelled';

export interface SpeakHandle {
  id: string;
  /** Văn bản sẽ đọc (đã chuẩn hóa). */
  spokenText: string;
  done: Promise<SpeakResult>;
  cancel: () => void;
}

type Listener = () => void;

interface Utterance {
  id: string;
  options: SpeakOptions;
  language: VoiceLanguage;
  remaining: number;
  settled: boolean;
  resolve: (result: SpeakResult) => void;
}

interface QueueItem {
  piece: SpeechPiece;
  style: TtsStyle;
  offset: number;
  utterance: Utterance;
}

export interface TtsEngineDeps {
  fetchAudio?: (request: TtsRequest, signal: AbortSignal) => Promise<Blob>;
  getStatus?: (signal?: AbortSignal) => Promise<VoiceStatus>;
  synth?: SpeechSynthesis | null;
  Utterance?: typeof SpeechSynthesisUtterance | null;
  createAudio?: () => HTMLAudioElement | null;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  isOnline?: () => boolean;
  now?: () => number;
  /** Kiểm tra lại giọng neural sau chừng này khi đã chuyển sang giọng trình duyệt. */
  recheckMs?: number;
  /** Chờ danh sách giọng của trình duyệt tối đa chừng này (Android không phát voiceschanged). */
  voicesWaitMs?: number;
  /** Chờ trạng thái giọng neural tối đa chừng này trước câu đầu; quá thì đọc bằng giọng trình duyệt. */
  statusWaitMs?: number;
  /** Chờ âm thanh một đoạn tối đa chừng này. */
  audioTimeoutMs?: number;
  cacheSize?: number;
}

export const TTS_RECHECK_MS = 10 * 60_000;
const SLOW_AUDIO_RECHECK_MS = 2 * 60_000;
// Một tệp WAV rỗng hợp lệ: phát trong cú chạm đầu tiên để mở khóa tự phát âm thanh (iOS/Android).
const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
// Android hay "nuốt" câu đọc ngay sau cancel(): chờ một nhịp ngắn.
const AFTER_CANCEL_MS = 120;

const IDLE: TtsState = { status: 'idle', piece: null, utteranceId: null, backend: null };

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function isAutoplayBlocked(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'NotAllowedError'
  );
}

export class TtsEngine {
  private readonly deps: Required<Omit<TtsEngineDeps, 'synth' | 'Utterance' | 'createAudio'>>;
  private readonly synth: SpeechSynthesis | null;
  private readonly Utterance: typeof SpeechSynthesisUtterance | null;
  private readonly createAudio: () => HTMLAudioElement | null;
  private audio: HTMLAudioElement | null | undefined;

  private state: TtsState = IDLE;
  private readonly listeners = new Set<Listener>();
  private queue: QueueItem[] = [];
  private generation = 0;
  private runningGeneration = -1;
  private current: { item: QueueItem; controller: AbortController } | null = null;
  private counter = 0;

  private status: VoiceStatus | null = null;
  private statusAt = 0;
  private statusPromise: Promise<VoiceStatus> | null = null;
  private neuralOffUntil = 0;

  private readonly cache = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<string>>();
  private readonly fetches = new Set<AbortController>();
  private playingUrl: string | null = null;

  private voicesPromise: Promise<void> | null = null;
  private lastCancelAt = -Infinity;
  private unlocked = false;
  private autoplayBlocked = false;

  constructor(deps: TtsEngineDeps = {}) {
    const hasWindow = typeof window !== 'undefined';
    this.synth =
      deps.synth !== undefined
        ? deps.synth
        : hasWindow && 'speechSynthesis' in window
          ? window.speechSynthesis
          : null;
    this.Utterance =
      deps.Utterance !== undefined
        ? deps.Utterance
        : typeof SpeechSynthesisUtterance !== 'undefined'
          ? SpeechSynthesisUtterance
          : null;
    this.createAudio =
      deps.createAudio ?? (() => (typeof Audio !== 'undefined' ? new Audio() : null));
    this.deps = {
      fetchAudio: deps.fetchAudio ?? fetchSpeechAudio,
      getStatus: deps.getStatus ?? getVoiceStatus,
      createObjectUrl: deps.createObjectUrl ?? ((blob) => URL.createObjectURL(blob)),
      revokeObjectUrl: deps.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url)),
      isOnline: deps.isOnline ?? (() => !isOffline()),
      now: deps.now ?? (() => Date.now()),
      recheckMs: deps.recheckMs ?? TTS_RECHECK_MS,
      voicesWaitMs: deps.voicesWaitMs ?? 1500,
      statusWaitMs: deps.statusWaitMs ?? 1200,
      audioTimeoutMs: deps.audioTimeoutMs ?? 8000,
      cacheSize: deps.cacheSize ?? 24,
    };
  }

  // ------------------------------------------------------------------ trạng thái
  getState = (): TtsState => this.state;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Có đọc được không (giọng trình duyệt hoặc phát âm thanh). */
  get supported() {
    return Boolean((this.synth && this.Utterance) || this.getAudio());
  }

  private setState(next: TtsState) {
    const prev = this.state;
    if (
      prev.status === next.status &&
      prev.piece === next.piece &&
      prev.utteranceId === next.utteranceId &&
      prev.backend === next.backend
    ) {
      return;
    }
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  private getAudio() {
    if (this.audio === undefined) {
      this.audio = this.createAudio();
      if (this.audio) this.audio.preload = 'auto';
    }
    return this.audio;
  }

  // ------------------------------------------------------------------ API
  /** Tải trước trạng thái giọng neural (gọi khi mở chế độ giọng nói để câu đầu không phải chờ). */
  preload() {
    void this.loadStatus().catch(() => undefined);
  }

  speak(text: string, options: SpeakOptions = {}): SpeakHandle {
    if (options.interrupt !== false) this.cancel();
    const language = options.language ?? 'vi';
    const style = options.style ?? 'warm';
    const id = options.id ?? `tts-${(this.counter += 1)}`;
    const maxChars = this.status?.tts === 'neural' ? this.status.max_chars : 0;
    const pieces = prepareSpeech(text, language).flatMap((piece) =>
      maxChars && piece.text.length > maxChars
        ? splitIntoSpeechChunks(piece.text, { firstMax: maxChars, max: maxChars }).map((part) => ({
            text: part,
            lang: piece.lang,
          }))
        : [piece],
    );
    const spokenText = pieces.map((piece) => piece.text).join(' ');
    let resolve: (result: SpeakResult) => void = () => undefined;
    const done = new Promise<SpeakResult>((settle) => {
      resolve = settle;
    });
    const utterance: Utterance = {
      id,
      options,
      language,
      remaining: pieces.length,
      settled: false,
      resolve: (result) => {
        if (utterance.settled) return;
        utterance.settled = true;
        resolve(result);
      },
    };
    const handle: SpeakHandle = {
      id,
      spokenText,
      done,
      cancel: () => this.cancelUtterance(utterance),
    };
    if (!pieces.length) {
      utterance.resolve('done');
      return handle;
    }
    options.onStart?.(spokenText);
    let offset = 0;
    for (const piece of pieces) {
      this.queue.push({ piece, style, offset, utterance });
      offset += piece.text.length + 1;
    }
    void this.pump();
    return handle;
  }

  /** Dừng ngay mọi lời đang đọc và đang chờ. */
  cancel() {
    this.generation += 1;
    const pending = this.queue;
    this.queue = [];
    this.current?.controller.abort();
    this.current = null;
    for (const controller of this.fetches) controller.abort();
    this.fetches.clear();
    this.stopOutputs();
    for (const item of pending) item.utterance.resolve('cancelled');
    this.setState(IDLE);
  }

  /** Mở khóa phát âm thanh — gọi trong một thao tác của người dùng (chạm, phím). */
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    this.autoplayBlocked = false;
    const audio = this.getAudio();
    if (audio && this.state.status === 'idle') {
      audio.muted = true;
      audio.src = SILENT_WAV;
      const played = audio.play();
      void Promise.resolve(played)
        .then(() => audio.pause())
        .catch(() => {
          this.unlocked = false;
        })
        .finally(() => {
          audio.muted = false;
        });
    }
    if (this.synth && this.Utterance && !this.synth.speaking) {
      // iOS chỉ cho đọc sau khi đã đọc một lần trong thao tác của người dùng.
      const primer = new this.Utterance(' ');
      primer.volume = 0;
      this.synth.speak(primer);
    }
  }

  /** Gắn mở khóa vào cú chạm/phím đầu tiên trên trang. Trả về hàm gỡ. */
  installUnlock(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window) {
    const events = ['pointerdown', 'keydown', 'touchend'] as const;
    const handler = () => {
      this.unlock();
      if (this.unlocked) remove();
    };
    const remove = () => {
      for (const name of events) target.removeEventListener(name, handler, true);
    };
    for (const name of events) target.addEventListener(name, handler, true);
    return remove;
  }

  /** Tab hiện lại: Chrome tạm dừng speechSynthesis khi tab bị ẩn. */
  resumeIfPaused() {
    if (this.synth?.paused) this.synth.resume();
  }

  // ------------------------------------------------------------------ hàng đợi
  private cancelUtterance(utterance: Utterance) {
    if (utterance.settled) return;
    this.queue = this.queue.filter((item) => item.utterance !== utterance);
    if (this.current?.item.utterance === utterance) {
      this.current.controller.abort();
      this.stopOutputs();
    }
    utterance.resolve('cancelled');
    if (!this.queue.length && !this.current) this.setState(IDLE);
  }

  private async pump() {
    const generation = this.generation;
    if (this.runningGeneration === generation) return;
    this.runningGeneration = generation;
    try {
      while (generation === this.generation && this.queue.length) {
        const item = this.queue[0]!;
        const controller = new AbortController();
        this.current = { item, controller };
        const backend = await this.play(item, controller.signal, generation);
        if (generation !== this.generation) return;
        if (this.current?.item === item) this.current = null;
        const index = this.queue.indexOf(item);
        if (index >= 0) this.queue.splice(index, 1);
        if (!controller.signal.aborted && backend) {
          item.utterance.remaining -= 1;
          if (item.utterance.remaining <= 0) item.utterance.resolve('done');
        }
      }
    } finally {
      if (this.runningGeneration === generation) this.runningGeneration = -1;
      if (generation === this.generation && !this.queue.length) {
        this.current = null;
        this.setState(IDLE);
      }
    }
  }

  private announce(item: QueueItem, backend: TtsBackend) {
    this.setState({
      status: 'speaking',
      piece: item.piece,
      utteranceId: item.utterance.id,
      backend,
    });
    item.utterance.options.onWord?.(0, item.offset);
  }

  /** Đọc một đoạn; trả về giọng đã dùng (null nếu bị hủy giữa chừng). */
  private async play(
    item: QueueItem,
    signal: AbortSignal,
    generation: number,
  ): Promise<TtsBackend | null> {
    this.setState({
      status: 'speaking',
      piece: item.piece,
      utteranceId: item.utterance.id,
      backend: this.state.backend,
    });
    if (await this.neuralReady()) {
      if (signal.aborted) return null;
      try {
        // Tải đoạn này trước, rồi tải trước 1–2 đoạn kế tiếp trong lúc chờ/đọc.
        const pending = this.audioUrl(item, true);
        this.prefetchAfter(item, generation);
        const url = await pending;
        if (signal.aborted || generation !== this.generation) return null;
        if (url) {
          this.announce(item, 'neural');
          await this.playAudio(url, signal);
          return signal.aborted ? null : 'neural';
        }
      } catch (error) {
        if (signal.aborted || generation !== this.generation) return null;
        if (isAutoplayBlocked(error)) this.autoplayBlocked = true;
        else this.onNeuralError(error);
      }
    }
    if (signal.aborted) return null;
    this.announce(item, 'browser');
    await this.playBrowser(item, signal);
    return signal.aborted ? null : 'browser';
  }

  private stopOutputs() {
    const audio = this.audio;
    if (audio && !audio.paused) audio.pause();
    if (this.synth && (this.synth.speaking || this.synth.pending)) {
      this.synth.cancel();
      this.lastCancelAt = this.deps.now();
    }
  }

  // ------------------------------------------------------------------ giọng neural
  private loadStatus() {
    if (!this.statusPromise) {
      this.statusPromise = this.deps
        .getStatus()
        .catch((): VoiceStatus => ({ tts: 'unavailable', voices: {}, max_chars: 0 }))
        .then((status) => {
          this.status = status;
          this.statusAt = this.deps.now();
          if (status.tts !== 'neural') this.disableNeural(this.deps.recheckMs);
          return status;
        })
        .finally(() => {
          this.statusPromise = null;
        });
    }
    return this.statusPromise;
  }

  /**
   * 429 TTS_RATE_LIMITED: nghỉ theo Retry-After; 422 (đoạn quá dài/không hợp lệ): chỉ đoạn này đọc
   * bằng giọng trình duyệt; còn lại (503 TTS_UNAVAILABLE, mạng, âm thanh hỏng): nghỉ tới lần
   * kiểm tra lại.
   */
  private onNeuralError(error: unknown) {
    if (error instanceof ApiError && error.status === 422) return;
    if (error instanceof ApiError && error.status === 429) {
      this.disableNeural((error.retryAfter ?? 60) * 1000);
      return;
    }
    if (this.deps.now() >= this.neuralOffUntil) this.disableNeural(this.deps.recheckMs);
  }

  private disableNeural(ms: number) {
    this.neuralOffUntil = this.deps.now() + ms;
  }

  private async neuralReady() {
    if (!this.getAudio() || this.autoplayBlocked || !this.deps.isOnline()) return false;
    const now = this.deps.now();
    if (now < this.neuralOffUntil) return false;
    if (!this.status || now - this.statusAt >= this.deps.recheckMs) {
      // Không bắt câu đầu chờ máy chủ thức dậy: quá hạn thì đọc giọng trình duyệt trước.
      const status = await withTimeout(this.loadStatus(), this.deps.statusWaitMs);
      if (!status) return false;
    }
    return this.status?.tts === 'neural' && this.deps.now() >= this.neuralOffUntil;
  }

  private cacheKey(item: Pick<QueueItem, 'piece' | 'style'>) {
    return `${item.piece.lang}|${item.style}|${item.piece.text}`;
  }

  private remember(key: string, url: string) {
    this.cache.delete(key);
    this.cache.set(key, url);
    while (this.cache.size > this.deps.cacheSize) {
      const oldest = [...this.cache.entries()].find(([, value]) => value !== this.playingUrl);
      if (!oldest) break;
      this.cache.delete(oldest[0]);
      this.deps.revokeObjectUrl(oldest[1]);
    }
  }

  /** Âm thanh của một đoạn (bộ nhớ đệm → yêu cầu đang chạy → tải mới). */
  private async audioUrl(item: QueueItem, waitForIt: boolean): Promise<string | undefined> {
    const key = this.cacheKey(item);
    const cached = this.cache.get(key);
    if (cached) {
      this.remember(key, cached);
      return cached;
    }
    let request = this.inflight.get(key);
    if (!request) {
      const controller = new AbortController();
      this.fetches.add(controller);
      request = this.deps
        .fetchAudio(
          { text: item.piece.text, language: item.piece.lang, style: item.style },
          controller.signal,
        )
        .then((blob) => {
          const url = this.deps.createObjectUrl(blob);
          this.remember(key, url);
          return url;
        })
        .finally(() => {
          this.inflight.delete(key);
          this.fetches.delete(controller);
        });
      this.inflight.set(key, request);
      // Tải trước bị lỗi: để lần đọc thật xử lý (tránh unhandled rejection).
      request.catch(() => undefined);
      const timeout = setTimeout(() => {
        if (this.inflight.get(key) === request) {
          controller.abort();
          this.disableNeural(SLOW_AUDIO_RECHECK_MS);
        }
      }, this.deps.audioTimeoutMs);
      void request.finally(() => clearTimeout(timeout)).catch(() => undefined);
    }
    if (!waitForIt) return undefined;
    try {
      return await request;
    } catch (error) {
      if (isAbortError(error)) throw new Error('TTS audio timed out', { cause: error });
      throw error;
    }
  }

  /** Tải trước 2 đoạn kế tiếp trong lúc đang đọc đoạn này. */
  private prefetchAfter(item: QueueItem, generation: number) {
    const index = this.queue.indexOf(item);
    for (const next of this.queue.slice(index + 1, index + 3)) {
      if (generation !== this.generation) return;
      void this.audioUrl(next, false).catch(() => undefined);
    }
  }

  private playAudio(url: string, signal: AbortSignal) {
    const audio = this.getAudio()!;
    // Không bao giờ hai giọng cùng lúc.
    if (this.synth?.speaking) this.synth.cancel();
    return new Promise<void>((resolve, reject) => {
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(watchdog);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        audio.removeEventListener('loadedmetadata', onMeta);
        signal.removeEventListener('abort', onAbort);
        if (this.playingUrl === url) this.playingUrl = null;
      };
      const onEnded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('TTS audio failed to play'));
      };
      const onAbort = () => {
        cleanup();
        audio.pause();
        resolve();
      };
      // Một số WebView Android không phát `ended`: chốt theo độ dài âm thanh.
      const onMeta = () => {
        clearTimeout(watchdog);
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          watchdog = setTimeout(onEnded, audio.duration * 1000 + 1500);
        }
      };
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      audio.addEventListener('loadedmetadata', onMeta);
      signal.addEventListener('abort', onAbort, { once: true });
      watchdog = setTimeout(onEnded, 60_000);
      this.playingUrl = url;
      audio.muted = false;
      audio.src = url;
      Promise.resolve(audio.play()).catch((error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  // ------------------------------------------------------------------ giọng trình duyệt
  private waitForVoices() {
    const synth = this.synth;
    if (!synth || synth.getVoices().length) return Promise.resolve();
    if (!this.voicesPromise) {
      this.voicesPromise = new Promise<void>((resolve) => {
        const check = () => {
          if (synth.getVoices().length) finish();
        };
        const finish = () => {
          clearInterval(poll);
          clearTimeout(stop);
          synth.removeEventListener('voiceschanged', check);
          resolve();
        };
        synth.addEventListener('voiceschanged', check);
        const poll = setInterval(check, 100);
        const stop = setTimeout(finish, this.deps.voicesWaitMs);
      });
    }
    return this.voicesPromise;
  }

  private async playBrowser(item: QueueItem, signal: AbortSignal) {
    const synth = this.synth;
    const Ctor = this.Utterance;
    if (!synth || !Ctor) return;
    const audio = this.audio;
    if (audio && !audio.paused) audio.pause();
    await this.waitForVoices();
    const wait = this.lastCancelAt + AFTER_CANCEL_MS - this.deps.now();
    if (wait > 0) await delay(wait);
    if (signal.aborted) return;

    const { piece, utterance: owner } = item;
    const voices = synth.getVoices();
    let voice = pickBrowserVoice(voices, piece.lang);
    let lang = piece.lang;
    // Từ nước ngoài chen trong câu mà máy không có giọng đó: đọc bằng giọng của câu (không im lặng).
    if (!voice && piece.lang !== owner.language) {
      voice = pickBrowserVoice(voices, owner.language);
      lang = owner.language;
    }
    const tuning = voiceTuning(voice, lang, item.style);
    const spoken = new Ctor(piece.text);
    // Không có giọng đúng ngôn ngữ: chỉ đặt `lang`, để hệ điều hành tự chọn (không gán giọng sai).
    spoken.lang = voice?.lang ?? (lang === 'vi' ? 'vi-VN' : 'en-US');
    if (voice) spoken.voice = voice;
    spoken.rate = tuning.rate;
    spoken.pitch = tuning.pitch;

    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(watchdog);
        signal.removeEventListener('abort', onAbort);
        spoken.onend = null;
        spoken.onerror = null;
        spoken.onboundary = null;
        resolve();
      };
      const onAbort = () => finish();
      signal.addEventListener('abort', onAbort, { once: true });
      spoken.onend = finish;
      spoken.onerror = finish;
      const onWord = owner.options.onWord;
      if (onWord) {
        spoken.onboundary = (event) => {
          if (!event.name || event.name === 'word') {
            onWord(event.charLength || 3, item.offset + (event.charIndex || 0));
          }
        };
      }
      // Trình duyệt quên phát `end` (Android, tab ẩn): chốt theo ước lượng thời gian đọc.
      const seconds = piece.text.length / (12 * tuning.rate) + 4;
      const watchdog = setTimeout(() => {
        if (synth.speaking) synth.cancel();
        finish();
      }, seconds * 1000);
      if (synth.paused) synth.resume();
      synth.speak(spoken);
    });
  }
}

let shared: TtsEngine | null = null;

/** Bộ đọc dùng chung toàn ứng dụng (một giọng tại một thời điểm). */
export function getTtsEngine() {
  if (!shared) {
    shared = new TtsEngine();
    if (typeof window !== 'undefined') {
      shared.installUnlock();
      const engine = shared;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') engine.resumeIfPaused();
      });
    }
  }
  return shared;
}

/** Chỉ dùng trong test: thay bộ đọc dùng chung. */
export function setTtsEngineForTesting(engine: TtsEngine | null) {
  shared = engine;
}
