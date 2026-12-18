import { isBargeInStop, isStopSpeaking, normalizeSpeech } from '@/features/cooking/voiceCommands';
import type { RecognitionLike, RecognitionResultEvent } from '@/features/voice/recognition';
import { recognitionLocale } from '@/features/voice/recognition';
import { stripForSpeech, type VoiceLanguage } from '@/features/voice/textNormalize';
import type { TtsStyle } from '@/features/voice/ttsApi';
import type { SpeakHandle, SpeakOptions, SpeakResult } from '@/features/voice/ttsEngine';

/**
 * Hội thoại rảnh tay (không phụ thuộc React):
 * idle → listening → thinking → speaking → listening…
 * - Không cắt lời: chỉ chốt lượt nói sau kết quả cuối + một quãng im lặng (dài hơn nếu câu dừng ở
 *   từ nối/từ đệm như "và", "rồi", "ừm").
 * - Bán song công: lúc đang nói chỉ nghe từ khóa dừng (bỏ qua tiếng của chính mình lọt vào micro).
 * - Nói xong tự nghe tiếp; nhận diện tự dừng/lỗi mạng thì khởi động lại có giãn cách; im lặng lâu
 *   thì tạm dừng ('paused') cho đỡ pin; micro bị chặn → 'blocked'; mất mạng → 'offline'.
 */
export type ConversationState =
  'idle' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'blocked' | 'offline';

export type BlockedReason = 'permission' | 'no-microphone' | 'unsupported' | 'language';

/**
 * Câu trả lời dạng luồng kèm bản cuối: đọc ngay các câu trọn vẹn từ `deltas`, rồi khi có `final`
 * (sự kiện `done` — lời nói đã làm sạch) chỉ đọc phần chưa đọc của bản cuối.
 */
export interface StreamingReply {
  deltas: AsyncIterable<string>;
  final: Promise<string | null | undefined>;
}

export type UserTurnReply = string | null | undefined | AsyncIterable<string> | StreamingReply;

export interface ConversationSnapshot {
  state: ConversationState;
  /** Lời người dùng đang nói dở (kể cả phần chưa chốt). */
  interimTranscript: string;
  lastUserText: string;
  lastReply: string;
  blockedReason: BlockedReason | null;
  /** Lượt hỏi gần nhất bị lỗi (mạng, máy chủ) — giao diện có thể báo nhẹ. */
  turnFailed: boolean;
}

export interface ConversationOptions {
  language: VoiceLanguage;
  /** Gửi lượt nói; trả về câu trả lời (chuỗi), luồng chữ (AsyncIterable) hoặc null (không nói gì). */
  onUserTurn: (text: string, signal: AbortSignal) => UserTurnReply | Promise<UserTurnReply>;
  /** Lệnh xử lý tại chỗ trước (cook mode: "bước tiếp", "hẹn giờ"…). true = đã xử lý. */
  commandsFirst?: (text: string) => boolean | Promise<boolean>;
  style?: TtsStyle;
  /** Nghe từ khóa dừng trong lúc đang nói (mặc định true). */
  bargeIn?: boolean;
  /** Im lặng sau câu nói hoàn chỉnh trước khi chốt lượt (ms). */
  silenceMs?: number;
  /** Im lặng khi câu dừng ở từ nối/từ đệm (ms). */
  fillerSilenceMs?: number;
  /** Chỉ có kết quả tạm (Safari không chốt) mà im lặng chừng này thì chốt luôn (ms). */
  interimSilenceMs?: number;
  /** Không ai nói trong chừng này thì tạm dừng nghe (ms). */
  idleTimeoutMs?: number;
}

export interface ConversationTts {
  speak: (text: string, options?: SpeakOptions) => SpeakHandle;
  cancel: () => void;
}

export interface ConversationDeps {
  createRecognition: () => RecognitionLike | null;
  tts: ConversationTts;
  isOnline: () => boolean;
  isHidden?: () => boolean;
  /** Theo dõi online/offline/ẩn-hiện tab; trả về hàm gỡ. */
  watchEnvironment?: (onChange: () => void) => () => void;
}

export const SILENCE_MS = 1100;
export const FILLER_SILENCE_MS = 2200;
export const INTERIM_SILENCE_MS = 2600;
export const IDLE_TIMEOUT_MS = 3 * 60_000;
const MAX_FAILURES = 8;
const QUICK_END_MS = 1000;

// Từ nối/từ đệm ở cuối câu: người nói thường còn nói tiếp.
const FILLERS = new Set([
  'và',
  'rồi',
  'là',
  'mà',
  'thì',
  'ừm',
  'ừ',
  'ờ',
  'à',
  'ơ',
  'hừm',
  'với',
  'hoặc',
  'hay',
  'nhưng',
  'còn',
  'để',
  'cho',
  'của',
  'thêm',
  'kiểu',
  'tức',
  'and',
  'or',
  'but',
  'so',
  'then',
  'the',
  'a',
  'to',
  'with',
  'um',
  'uh',
  'uhm',
  'er',
  'erm',
  'like',
]);
// "xong rồi", "được rồi"… là câu trọn vẹn, không phải từ nối.
const DONE_BEFORE_ROI = new Set([
  'xong',
  'được',
  'đủ',
  'hết',
  'chín',
  'sôi',
  'mềm',
  'ổn',
  'thôi',
  'vàng',
  'nhừ',
  'có',
  'làm',
]);

export function endsWithFiller(text: string) {
  const words = normalizeSpeech(text).split(' ').filter(Boolean);
  const last = words.at(-1);
  if (!last || !FILLERS.has(last)) return false;
  if (last === 'rồi' && words.length > 1 && DONE_BEFORE_ROI.has(words.at(-2)!)) return false;
  return true;
}

/** Tách các câu đã trọn vẹn khỏi phần chữ đang stream. */
export function takeSentences(buffer: string, first: boolean): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = /[.!?…;](?=\s)|\n/.exec(rest);
    if (!match) break;
    const end = match.index + match[0].length;
    const sentence = rest.slice(0, end).trim();
    rest = rest.slice(end);
    if (/[\p{L}\p{N}]/u.test(sentence)) ready.push(sentence);
  }
  // Câu đầu dài mà chưa có dấu chấm: nói ngay tới dấu phẩy để bắt đầu sớm.
  const limit = first && !ready.length ? 80 : 200;
  if (rest.length > limit) {
    const comma = rest.lastIndexOf(', ');
    if (comma > 20) {
      ready.push(rest.slice(0, comma + 1).trim());
      rest = rest.slice(comma + 2);
    }
  }
  return { ready, rest };
}

/**
 * Phần của `finalText` chưa được đọc, biết rằng `spokenText` (ghép từ các đoạn stream) đã đọc.
 * So theo từ đã chuẩn hóa (bỏ dấu câu/markdown); bản cuối khác bản stream thì đọc tiếp từ chỗ
 * bắt đầu khác nhau.
 */
export function unspokenRemainder(finalText: string, spokenText: string) {
  const spoken = normalizeSpeech(stripForSpeech(spokenText)).split(' ').filter(Boolean);
  const tokens = stripForSpeech(finalText).split(/\s+/).filter(Boolean);
  let matched = 0;
  let cut = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const words = normalizeSpeech(tokens[index]!).split(' ').filter(Boolean);
    if (matched + words.length > spoken.length) break;
    if (words.some((word, offset) => spoken[matched + offset] !== word)) break;
    matched += words.length;
    cut = index + 1;
  }
  return tokens
    .slice(cut)
    .join(' ')
    .replace(/^[,.;:!?…]+\s*/, '')
    .trim();
}

/**
 * Ghép các đoạn nhận dạng thành một câu. Chrome trên Android (continuous) hay trả mỗi kết quả là
 * cả câu tích lũy ("hẹn", "hẹn giờ", "hẹn giờ 10 phút") hoặc lặp lại đoạn trước: chỉ giữ bản đầy
 * đủ nhất thay vì nối thành "hẹn hẹn giờ hẹn giờ 10 phút".
 */
export function mergeTranscripts(parts: readonly string[]) {
  const out: string[] = [];
  for (const part of parts) {
    const text = part.trim();
    if (!text) continue;
    const last = out.at(-1);
    if (last !== undefined) {
      const before = normalizeSpeech(last);
      const next = normalizeSpeech(text);
      if (next.startsWith(before)) {
        out[out.length - 1] = text;
        continue;
      }
      if (before.startsWith(next) || before.endsWith(next)) continue;
    }
    out.push(text);
  }
  return out.join(' ');
}

// Tiếng loa của chính mình lọt vào micro ngay sau khi nói xong: bỏ câu nghe được nếu nó chỉ là
// một đoạn trong lời vừa đọc (từ 4 từ trở lên, trong vòng vài giây).
const ECHO_WINDOW_MS = 4000;
const ECHO_MIN_WORDS = 4;

export function isOwnEcho(heard: string, spoken: string) {
  const words = normalizeSpeech(heard);
  if (!words || words.split(' ').length < ECHO_MIN_WORDS) return false;
  return ` ${normalizeSpeech(stripForSpeech(spoken))} `.includes(` ${words} `);
}

function isStreamingReply(value: unknown): value is StreamingReply {
  return (
    typeof value === 'object' &&
    value !== null &&
    'deltas' in value &&
    'final' in value &&
    isAsyncIterable((value as StreamingReply).deltas)
  );
}

const INITIAL: ConversationSnapshot = {
  state: 'idle',
  interimTranscript: '',
  lastUserText: '',
  lastReply: '',
  blockedReason: null,
  turnFailed: false,
};

function isAsyncIterable(value: unknown): value is AsyncIterable<string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
}

export class VoiceConversation {
  private options: ConversationOptions;
  private readonly deps: ConversationDeps;
  private snapshot: ConversationSnapshot = INITIAL;
  private readonly listeners = new Set<() => void>();

  private active = false;
  private recognition: RecognitionLike | null = null;
  private session = 0;
  private sessionStartedAt = 0;
  private sessionHadResult = false;
  private discardBefore = 0;
  private lastResultsLength = 0;
  private carry = '';
  private currentFinal = '';
  private currentInterim = '';
  private lastSpoken = '';
  private lastSpokeAt = 0;
  private failures = 0;

  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private unwatch: (() => void) | null = null;

  private turnId = 0;
  private turnAbort: AbortController | null = null;
  private echoText = '';

  constructor(options: ConversationOptions, deps: ConversationDeps) {
    this.options = options;
    this.deps = deps;
  }

  setOptions(options: ConversationOptions) {
    const languageChanged = options.language !== this.options.language;
    this.options = options;
    // Đổi ngôn ngữ giữa chừng: khởi động lại nhận diện với ngôn ngữ mới.
    if (languageChanged && this.recognition) {
      this.stopRecognition();
      this.ensureRecognition();
    }
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<ConversationSnapshot>) {
    const next = { ...this.snapshot, ...patch };
    const changed = (Object.keys(patch) as (keyof ConversationSnapshot)[]).some(
      (key) => next[key] !== this.snapshot[key],
    );
    if (!changed) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  private get bargeIn() {
    return this.options.bargeIn ?? true;
  }

  // ------------------------------------------------------------------ điều khiển
  start() {
    this.active = true;
    this.failures = 0;
    this.update({ blockedReason: null, turnFailed: false });
    if (!this.unwatch && this.deps.watchEnvironment) {
      this.unwatch = this.deps.watchEnvironment(() => this.onEnvironmentChange());
    }
    if (!this.deps.isOnline()) {
      this.goOffline();
      return;
    }
    this.listen();
  }

  stop() {
    // Chỉ im bộ đọc dùng chung khi hội thoại đang chạy (không cắt lời đọc của nơi khác).
    const wasRunning = this.active || this.snapshot.state !== 'idle';
    this.active = false;
    this.abortTurn();
    if (wasRunning) this.deps.tts.cancel();
    this.clearTimers();
    this.stopRecognition();
    this.unwatch?.();
    this.unwatch = null;
    this.carry = '';
    this.update({ state: 'idle', interimTranscript: '' });
  }

  /** Ngắt lời: dừng nói/hủy lượt đang nghĩ, nghe ngay. */
  interrupt() {
    if (!this.active) {
      this.deps.tts.cancel();
      return;
    }
    this.abortTurn();
    this.deps.tts.cancel();
    this.listen();
  }

  /** Nói một câu ngoài lượt (đọc bước nấu, báo giờ…); nói xong tự nghe tiếp nếu đang bật. */
  speak(text: string, options: Pick<SpeakOptions, 'onStart' | 'onWord' | 'id'> = {}) {
    this.abortTurn();
    const turn = this.turnId;
    return this.say(text, turn, options);
  }

  dispose() {
    this.stop();
    this.listeners.clear();
  }

  // ------------------------------------------------------------------ nghe
  private listen() {
    if (!this.active) return;
    clearTimeout(this.silenceTimer);
    this.discardBefore = this.lastResultsLength;
    this.carry = '';
    this.currentFinal = '';
    this.currentInterim = '';
    this.echoText = '';
    this.update({ state: 'listening', interimTranscript: '' });
    this.resetIdleTimer();
    this.ensureRecognition();
  }

  private wantsRecognition() {
    if (!this.active || this.deps.isHidden?.()) return false;
    const { state } = this.snapshot;
    return (
      state === 'listening' || ((state === 'speaking' || state === 'thinking') && this.bargeIn)
    );
  }

  private ensureRecognition() {
    if (this.recognition || !this.wantsRecognition()) return;
    clearTimeout(this.restartTimer);
    const recognition = this.deps.createRecognition();
    if (!recognition) {
      this.block('unsupported');
      return;
    }
    const session = (this.session += 1);
    recognition.lang = recognitionLocale(this.options.language);
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      if (session === this.session) this.handleResult(event);
    };
    recognition.onerror = (event) => {
      if (session === this.session) this.handleError(event.error);
    };
    recognition.onend = () => {
      if (session === this.session) this.handleEnd();
    };
    this.recognition = recognition;
    this.discardBefore = 0;
    this.lastResultsLength = 0;
    this.currentFinal = '';
    this.currentInterim = '';
    this.sessionHadResult = false;
    this.sessionStartedAt = Date.now();
    try {
      recognition.start();
    } catch {
      this.recognition = null;
      this.failures += 1;
      this.scheduleRestart();
    }
  }

  private stopRecognition() {
    clearTimeout(this.restartTimer);
    const recognition = this.recognition;
    this.recognition = null;
    this.session += 1;
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try {
      recognition.abort();
    } catch {
      // Đã dừng sẵn.
    }
  }

  private scheduleRestart() {
    clearTimeout(this.restartTimer);
    if (!this.wantsRecognition()) return;
    if (this.failures >= MAX_FAILURES) {
      this.pause();
      return;
    }
    const wait = this.failures === 0 ? 150 : Math.min(300 * 2 ** (this.failures - 1), 5000);
    this.restartTimer = setTimeout(() => this.ensureRecognition(), wait);
  }

  private handleEnd() {
    this.recognition = null;
    // Lời đã chốt nhưng chưa hết quãng im lặng: giữ lại cho phiên nhận diện kế tiếp.
    // Nhận diện bị ngắt giữa chừng (Android) khi mới có kết quả tạm: giữ cả phần đó.
    if (this.snapshot.state === 'listening' && (this.currentFinal || this.currentInterim)) {
      this.carry = mergeTranscripts([this.carry, this.currentFinal, this.currentInterim]);
    }
    this.currentFinal = '';
    this.currentInterim = '';
    this.discardBefore = 0;
    this.lastResultsLength = 0;
    if (!this.sessionHadResult && Date.now() - this.sessionStartedAt < QUICK_END_MS) {
      this.failures += 1;
    }
    this.scheduleRestart();
  }

  private handleError(error: string) {
    switch (error) {
      case 'not-allowed':
      case 'service-not-allowed':
        this.block('permission');
        return;
      case 'audio-capture':
        this.block('no-microphone');
        return;
      case 'language-not-supported':
        this.block('language');
        return;
      case 'no-speech':
      case 'aborted':
        // Bình thường khi im lặng / bị hệ thống ngắt: onend sẽ khởi động lại.
        return;
      case 'network':
        if (!this.deps.isOnline()) {
          this.goOffline();
          return;
        }
        this.failures += 1;
        return;
      default:
        this.failures += 1;
    }
  }

  private handleResult(event: RecognitionResultEvent) {
    this.lastResultsLength = event.results.length;
    this.sessionHadResult = true;
    this.failures = 0;
    const finals: string[] = [];
    const interims: string[] = [];
    for (let index = this.discardBefore; index < event.results.length; index += 1) {
      const result = event.results[index];
      const text = result?.[0]?.transcript?.trim() ?? '';
      if (!text) continue;
      if (result?.isFinal) finals.push(text);
      else interims.push(text);
    }
    const finalText = mergeTranscripts(finals);
    const interim = mergeTranscripts(interims);
    const { state } = this.snapshot;
    if (state === 'speaking' || state === 'thinking') {
      this.checkBargeIn(`${finalText} ${interim}`.trim());
      return;
    }
    if (state !== 'listening') return;
    this.currentFinal = finalText;
    this.currentInterim = interim;
    const heardFinal = mergeTranscripts([this.carry, finalText]);
    const heard = mergeTranscripts([heardFinal, interim]);
    if (!heard) return;
    this.update({ interimTranscript: heard });
    this.resetIdleTimer();
    clearTimeout(this.silenceTimer);
    if (interim) {
      this.silenceTimer = setTimeout(
        () => void this.commitTurn(heard),
        this.options.interimSilenceMs ?? INTERIM_SILENCE_MS,
      );
      return;
    }
    const wait = endsWithFiller(heardFinal)
      ? (this.options.fillerSilenceMs ?? FILLER_SILENCE_MS)
      : (this.options.silenceMs ?? SILENCE_MS);
    this.silenceTimer = setTimeout(() => void this.commitTurn(heardFinal), wait);
  }

  private checkBargeIn(heard: string) {
    if (!heard || !this.bargeIn) return;
    const echo = this.echoText;
    const own = ` ${normalizeSpeech(echo)} `;
    const userStop =
      isBargeInStop(heard, echo) ||
      (isStopSpeaking(heard) && !own.includes(` ${normalizeSpeech(heard)} `));
    if (userStop) this.interrupt();
  }

  // ------------------------------------------------------------------ lượt nói
  private async commitTurn(raw: string) {
    clearTimeout(this.silenceTimer);
    const text = raw.trim();
    // Bỏ mọi kết quả đã nghe tới giờ khỏi lượt sau.
    this.discardBefore = this.lastResultsLength;
    this.carry = '';
    this.currentFinal = '';
    this.currentInterim = '';
    if (!text || !this.active || this.snapshot.state !== 'listening') return;
    if (Date.now() - this.lastSpokeAt < ECHO_WINDOW_MS && isOwnEcho(text, this.lastSpoken)) {
      this.update({ interimTranscript: '' });
      return;
    }
    const turn = (this.turnId += 1);
    this.update({ lastUserText: text, interimTranscript: '', turnFailed: false });

    if (this.options.commandsFirst) {
      let handled: boolean;
      try {
        handled = await this.options.commandsFirst(text);
      } catch {
        handled = false;
      }
      if (turn !== this.turnId) return;
      if (handled) {
        // Lệnh có thể đã tự nói (speak) — khi đó trạng thái đã là 'speaking'.
        if (this.snapshot.state === 'listening') this.resetIdleTimer();
        return;
      }
    }
    if (!this.deps.isOnline()) {
      this.goOffline();
      return;
    }

    this.update({ state: 'thinking' });
    if (!this.bargeIn) this.stopRecognition();
    const controller = new AbortController();
    this.turnAbort = controller;
    try {
      const reply = await this.options.onUserTurn(text, controller.signal);
      if (turn !== this.turnId) return;
      if (isStreamingReply(reply)) {
        await this.sayStream(reply.deltas, turn, reply.final);
      } else if (isAsyncIterable(reply)) {
        await this.sayStream(reply, turn);
      } else if (reply && reply.trim()) {
        this.update({ lastReply: reply });
        await this.say(reply, turn);
      }
    } catch {
      if (turn === this.turnId) this.update({ turnFailed: true });
    } finally {
      if (this.turnAbort === controller) this.turnAbort = null;
    }
    if (turn === this.turnId && this.active) {
      if (!this.deps.isOnline()) this.goOffline();
      else this.listen();
    }
  }

  private abortTurn() {
    this.turnId += 1;
    this.turnAbort?.abort();
    this.turnAbort = null;
    clearTimeout(this.silenceTimer);
  }

  private startSpeaking(text: string, spokenText: string) {
    this.echoText = `${this.echoText} ${text} ${spokenText}`;
    if (this.snapshot.state !== 'speaking') {
      clearTimeout(this.idleTimer);
      this.update({ state: 'speaking', interimTranscript: '' });
      if (this.bargeIn) {
        // Từ giờ chỉ nghe từ khóa dừng; bỏ các kết quả cũ.
        this.discardBefore = this.lastResultsLength;
        this.ensureRecognition();
      } else {
        this.stopRecognition();
      }
    }
  }

  private async say(
    text: string,
    turn: number,
    options: Pick<SpeakOptions, 'onStart' | 'onWord' | 'id'> = {},
  ): Promise<SpeakResult> {
    const handle = this.deps.tts.speak(text, {
      ...options,
      language: this.options.language,
      style: this.options.style,
      interrupt: true,
    });
    if (this.active) this.startSpeaking(text, handle.spokenText);
    const result = await handle.done;
    this.noteSpoken(text);
    if (turn === this.turnId && this.active && this.snapshot.state === 'speaking') this.listen();
    return result;
  }

  private async sayStream(
    stream: AsyncIterable<string>,
    turn: number,
    final?: Promise<string | null | undefined>,
  ) {
    let buffer = '';
    let full = '';
    let spoken = '';
    const handles: SpeakHandle[] = [];
    const queue = (sentence: string) => {
      const handle = this.deps.tts.speak(sentence, {
        language: this.options.language,
        style: this.options.style,
        interrupt: handles.length === 0,
      });
      handles.push(handle);
      spoken = `${spoken} ${sentence}`;
      this.startSpeaking(sentence, handle.spokenText);
    };
    for await (const delta of stream) {
      if (turn !== this.turnId) return;
      buffer += delta;
      full += delta;
      this.update({ lastReply: full });
      const { ready, rest } = takeSentences(buffer, handles.length === 0);
      buffer = rest;
      for (const sentence of ready) queue(sentence);
    }
    if (turn !== this.turnId) return;
    const finalText = final ? await final : undefined;
    if (turn !== this.turnId) return;
    if (finalText && finalText.trim()) {
      this.update({ lastReply: finalText });
      const rest = unspokenRemainder(finalText, spoken);
      if (rest) queue(rest);
    } else if (buffer.trim()) {
      queue(buffer.trim());
    }
    await Promise.all(handles.map((handle) => handle.done));
    this.noteSpoken(spoken);
  }

  private noteSpoken(text: string) {
    this.lastSpoken = text;
    this.lastSpokeAt = Date.now();
  }

  // ------------------------------------------------------------------ trạng thái đặc biệt
  private block(reason: BlockedReason) {
    this.active = false;
    this.abortTurn();
    this.clearTimers();
    this.stopRecognition();
    this.update({ state: 'blocked', blockedReason: reason, interimTranscript: '' });
  }

  private pause() {
    this.clearTimers();
    this.stopRecognition();
    this.update({ state: 'paused', interimTranscript: '' });
  }

  private goOffline() {
    this.abortTurn();
    this.clearTimers();
    this.stopRecognition();
    this.update({ state: 'offline', interimTranscript: '' });
  }

  /** Tiếp tục sau khi tạm dừng (bấm "Nói tiếp"). */
  resume() {
    if (this.snapshot.state === 'blocked') return;
    this.start();
  }

  private onEnvironmentChange() {
    if (!this.active) return;
    if (this.snapshot.state === 'offline') {
      if (this.deps.isOnline()) this.listen();
      return;
    }
    if (!this.deps.isOnline() && this.snapshot.state === 'listening') {
      this.goOffline();
      return;
    }
    if (this.deps.isHidden?.()) return;
    this.failures = 0;
    this.ensureRecognition();
  }

  private resetIdleTimer() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.snapshot.state === 'listening') this.pause();
    }, this.options.idleTimeoutMs ?? IDLE_TIMEOUT_MS);
  }

  private clearTimers() {
    clearTimeout(this.silenceTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.restartTimer);
  }
}
