/**
 * Chuông báo khi vào bếp: âm chuông tự tổng hợp (không dùng tệp âm thanh có bản quyền), rung,
 * thông báo hệ thống qua service worker và giữ màn hình sáng (Wake Lock).
 *
 * Vì sao chuông từng "không kêu":
 * - AudioContext tạo ra ngoài thao tác bấm (lần đầu hết giờ) thì trình duyệt để ở trạng thái
 *   `suspended`; iOS còn chuyển sang `interrupted` sau khi khóa máy mà code cũ chỉ gọi lại
 *   `resume()` khi `suspended` → chuông "kêu" vào một AudioContext đang dừng.
 * - Tải lại trang (mở từ thông báo, Android dọn tab nền) mà chưa bấm gì thì chưa có gesture nào
 *   để mở khóa âm thanh.
 * - iOS tắt tiếng Web Audio khi gạt nút im lặng (phiên âm thanh "ambient").
 * Cách sửa: mở khóa cả Web Audio lẫn thẻ <audio> ở thao tác chạm đầu tiên trên trang, phát
 * chuông là một đoạn âm lặp (không phụ thuộc setInterval bị trình duyệt hãm khi ẩn tab), thử
 * Web Audio rồi tới thẻ <audio>, và phát lại khi quay về ứng dụng.
 */

// --- Âm chuông ----------------------------------------------------------------------------

const SAMPLE_RATE = 22_050;
/** Một chu kỳ chuông (giây); phát lặp tới khi người dùng tắt. */
export const CHIME_PERIOD_SECONDS = 2.6;
/** Âm lượng tăng dần từ nhẹ tới đủ nghe trong chừng này giây (kiểu chuông báo thức điện thoại). */
const FADE_IN_SECONDS = 8;
const START_VOLUME = 0.22;

type Note = { at: number; frequency: number; level: number };

// Bốn nốt kiểu đàn gỗ (marimba) đi lên rồi ngân lại nhẹ: A5 – C#6 – E6, nhắc A5 ở cuối.
const CHIME_NOTES: Note[] = [
  { at: 0, frequency: 880, level: 0.9 },
  { at: 0.16, frequency: 1108.73, level: 0.8 },
  { at: 0.32, frequency: 1318.51, level: 0.75 },
  { at: 0.72, frequency: 880, level: 0.55 },
];
// Tiếng "ting" ngắn cho lời nhắc trong ứng dụng.
const NOTICE_NOTES: Note[] = [
  { at: 0, frequency: 1046.5, level: 0.7 },
  { at: 0.14, frequency: 1567.98, level: 0.55 },
];

/**
 * Tổng hợp mẫu âm (mono, -1..1): mỗi nốt là sóng sin gốc + bồi âm bậc 4 tắt nhanh (tiếng gõ
 * mềm của dùi đàn gỗ), lên tiếng trong 8 ms rồi tắt dần theo hàm mũ nên không bị chói.
 */
export function synthesizeChime(
  notes: Note[] = CHIME_NOTES,
  seconds = CHIME_PERIOD_SECONDS,
  sampleRate = SAMPLE_RATE,
): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const samples = new Float32Array(length);
  const attack = 0.008;
  for (const note of notes) {
    const start = Math.round(note.at * sampleRate);
    const end = Math.min(length, start + Math.round(1.6 * sampleRate));
    for (let index = start; index < end; index += 1) {
      const t = (index - start) / sampleRate;
      const envelope = (t < attack ? t / attack : 1) * Math.exp(-t / 0.42);
      const mallet = Math.exp(-t / 0.05);
      const phase = 2 * Math.PI * note.frequency * t;
      samples[index]! +=
        note.level *
        envelope *
        (Math.sin(phase) + 0.22 * mallet * Math.sin(4 * phase) + 0.06 * Math.sin(2 * phase));
    }
  }
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  const scale = peak > 0 ? 0.7 / peak : 0;
  for (let index = 0; index < length; index += 1) samples[index]! *= scale;
  return samples;
}

/** Đóng gói mẫu âm thành tệp WAV PCM 16-bit để phát bằng thẻ <audio>. */
export function encodeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, index) => {
    const clamped = Math.max(-1, Math.min(1, value));
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  return buffer;
}

// --- Phát âm thanh -------------------------------------------------------------------------

let context: AudioContext | null = null;
let chimeBuffer: AudioBuffer | null = null;
let element: HTMLAudioElement | null = null;
let elementUrl: string | null = null;
let ringingNodes: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
let elementFade: number | null = null;
let vibrateLoop: number | null = null;
let ringing = false;
let unlockInstalled = false;
let playing: Promise<boolean> | null = null;

function audioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    context ??= new Ctor();
  } catch {
    return null;
  }
  return context;
}

/** iOS 16.4+: phiên "playback" để chuông vẫn kêu khi gạt nút im lặng (như đồng hồ báo thức). */
function preferPlaybackSession() {
  if (typeof navigator === 'undefined') return;
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session && session.type !== 'playback') {
    try {
      session.type = 'playback';
    } catch {
      // Trình duyệt không cho đổi: giữ mặc định.
    }
  }
}

function resumeContext(ctx: AudioContext): Promise<void> {
  // iOS dùng thêm trạng thái "interrupted" (sau khi khóa máy/cuộc gọi) ngoài "suspended".
  if (ctx.state !== 'running') return ctx.resume().catch(() => undefined);
  return Promise.resolve();
}

function audioElement() {
  if (typeof Audio === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  if (!element) {
    try {
      elementUrl ??= URL.createObjectURL(
        new Blob([encodeWav(synthesizeChime())], { type: 'audio/wav' }),
      );
      element = new Audio(elementUrl);
      element.loop = true;
      element.preload = 'auto';
    } catch {
      element = null;
    }
  }
  return element;
}

/**
 * Gọi trong thao tác bấm/chạm của người dùng để trình duyệt cho phép phát chuông về sau
 * (kể cả khi trang đang ẩn). Gọi nhiều lần không sao.
 */
export function unlockAudio() {
  preferPlaybackSession();
  const ctx = audioContext();
  if (ctx) {
    void resumeContext(ctx);
    // Một mẫu im lặng: Safari chỉ "mở khóa" khi thật sự phát gì đó trong gesture.
    try {
      const source = ctx.createBufferSource();
      source.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      source.connect(ctx.destination);
      source.start();
    } catch {
      // Bỏ qua: lần phát thật sẽ thử lại.
    }
  }
  const audio = audioElement();
  if (audio && !ringing && audio.paused) {
    // Phát câm rồi dừng ngay: iOS cho thẻ <audio> này tự phát về sau không cần gesture.
    audio.muted = true;
    let played: Promise<void> | undefined;
    try {
      played = audio.play();
    } catch {
      played = undefined;
    }
    void Promise.resolve(played)
      .then(() => {
        if (!ringing) {
          audio.pause();
          audio.currentTime = 0;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        audio.muted = false;
      });
  }
}

/**
 * Tự mở khóa âm thanh ở thao tác chạm/bấm phím đầu tiên trên trang (sau khi tải lại trang từ
 * thông báo, người dùng chưa bấm nút nào của bếp). Trả về hàm gỡ.
 */
export function installAudioUnlock(): () => void {
  if (typeof document === 'undefined' || unlockInstalled) return () => undefined;
  unlockInstalled = true;
  const events = ['pointerdown', 'touchend', 'keydown'] as const;
  const onGesture = () => {
    unlockAudio();
    // Đang kêu mà trước đó bị chặn: phát lại ngay trong gesture này.
    if (ringing) void playRing();
  };
  for (const name of events) document.addEventListener(name, onGesture, { capture: true });
  return () => {
    unlockInstalled = false;
    for (const name of events) document.removeEventListener(name, onGesture, { capture: true });
  };
}

function stopNodes() {
  if (ringingNodes) {
    try {
      ringingNodes.source.stop();
    } catch {
      // Đã dừng.
    }
    ringingNodes.source.disconnect();
    ringingNodes.gain.disconnect();
    ringingNodes = null;
  }
  if (elementFade !== null) window.clearInterval(elementFade);
  elementFade = null;
  if (element && !element.paused) {
    element.pause();
    element.currentTime = 0;
  }
}

async function playWithWebAudio(): Promise<boolean> {
  const ctx = audioContext();
  if (!ctx) return false;
  await Promise.race([resumeContext(ctx), new Promise((resolve) => setTimeout(resolve, 400))]);
  if (ringingNodes) return true;
  if (ctx.state !== 'running' || !ringing) return false;
  if (!chimeBuffer) {
    const samples = synthesizeChime();
    chimeBuffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE);
    chimeBuffer.getChannelData(0).set(samples);
  }
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = chimeBuffer;
  source.loop = true;
  const at = ctx.currentTime + 0.03;
  gain.gain.setValueAtTime(START_VOLUME, at);
  gain.gain.linearRampToValueAtTime(1, at + FADE_IN_SECONDS);
  source.connect(gain).connect(ctx.destination);
  source.start(at);
  ringingNodes = { source, gain };
  return true;
}

async function playWithElement(): Promise<boolean> {
  const audio = audioElement();
  if (!audio) return false;
  audio.muted = false;
  audio.loop = true;
  audio.volume = START_VOLUME;
  try {
    await audio.play();
  } catch {
    return false;
  }
  if (!ringing) {
    audio.pause();
    return false;
  }
  const startedAt = Date.now();
  elementFade = window.setInterval(() => {
    const progress = Math.min(1, (Date.now() - startedAt) / (FADE_IN_SECONDS * 1000));
    audio.volume = START_VOLUME + (1 - START_VOLUME) * progress;
    if (progress >= 1 && elementFade !== null) {
      window.clearInterval(elementFade);
      elementFade = null;
    }
  }, 250);
  return true;
}

/** Phát (hoặc phát lại) chuông lặp; true nếu có đường phát nào thành công. */
function playRing(): Promise<boolean> {
  if (!ringing) return Promise.resolve(false);
  if (ringingNodes || (element && !element.paused && !element.muted)) {
    return Promise.resolve(true);
  }
  playing ??= (async () => {
    try {
      if (await playWithWebAudio()) return true;
      return await playWithElement();
    } finally {
      playing = null;
    }
  })();
  return playing;
}

function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Không hỗ trợ rung.
  }
}

/** Bắt đầu đổ chuông (lặp tới khi gọi stopRinging), kèm rung nhịp nhẹ trên điện thoại. */
export function startRinging() {
  if (ringing) {
    void playRing();
    return;
  }
  ringing = true;
  void playRing();
  const pulse = () => vibrate([180, 120, 180]);
  pulse();
  vibrateLoop = window.setInterval(pulse, CHIME_PERIOD_SECONDS * 1000);
}

export function stopRinging() {
  ringing = false;
  stopNodes();
  if (vibrateLoop !== null) window.clearInterval(vibrateLoop);
  vibrateLoop = null;
  vibrate(0);
}

export function isRinging() {
  return ringing;
}

/** Quay lại ứng dụng (hiện tab, mở khóa máy): AudioContext có thể đã bị dừng, phát lại. */
export function resumeRinging() {
  if (!ringing) return;
  const ctx = context;
  if (ringingNodes && ctx && ctx.state !== 'running') {
    void resumeContext(ctx).then(() => {
      if (ctx.state !== 'running') {
        stopNodes();
        void playRing();
      }
    });
    return;
  }
  void playRing();
}

/** Tiếng "ting" ngắn, nhẹ cho lời nhắc trong ứng dụng (không lặp). */
export function playNotice() {
  const ctx = audioContext();
  if (!ctx || ctx.state !== 'running') return;
  try {
    const samples = synthesizeChime(NOTICE_NOTES, 1.2);
    const buffer = ctx.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    source.buffer = buffer;
    source.connect(gain).connect(ctx.destination);
    source.start();
  } catch {
    // Không phát được tiếng nhắc thì vẫn còn lời nhắc trên màn hình.
  }
}

/** Chỉ dùng trong test: đưa trạng thái mô-đun về ban đầu. */
export function resetAlarmForTests() {
  stopRinging();
  context = null;
  chimeBuffer = null;
  element = null;
  elementUrl = null;
  playing = null;
  unlockInstalled = false;
}

// --- Service worker và thông báo hệ thống ---------------------------------------------------

export function serviceWorkerSupported() {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}

export async function registerCookWorker() {
  if (!serviceWorkerSupported()) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

export const NOTIFICATION_ICON = '/images/brand/icon-192.png';
/** Biểu tượng nhỏ trên thanh trạng thái Android: hình đơn sắc trên nền trong suốt. */
export const NOTIFICATION_BADGE = '/icons/notification-badge.png';
export const TIMER_VIBRATION = [240, 120, 240, 120, 480];

const timerTag = (id: string) => `cook-timer-${id}`;

/** Nội dung thông báo hết giờ: ngắn, rõ việc cần làm (khớp với public/sw.js và máy chủ). */
export function timerNotificationContent(label: string) {
  return {
    title: `Hết giờ · ${label}`,
    body: 'Đến lúc kiểm tra món rồi. Chạm để mở bếp, hoặc tắt chuông ngay tại đây.',
  };
}

type TimerNotice = { id: string; label: string; url: string };

function timerNotificationOptions(timer: TimerNotice) {
  return {
    body: timerNotificationContent(timer.label).body,
    tag: timerTag(timer.id),
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: TIMER_VIBRATION,
    icon: NOTIFICATION_ICON,
    badge: NOTIFICATION_BADGE,
    timestamp: Date.now(),
    data: { url: timer.url, timer_id: timer.id, kind: 'cook-timer' },
    actions: [
      { action: 'done', title: 'Tắt chuông' },
      { action: 'snooze', title: 'Thêm 5 phút' },
    ],
  } as NotificationOptions;
}

/** Hiện thông báo hệ thống (cùng `tag` với thông báo đẩy nên không bị trùng). */
export async function showTimerNotification(timer: TimerNotice) {
  if (notificationPermission() !== 'granted') return;
  const options = timerNotificationOptions(timer);
  const { title } = timerNotificationContent(timer.label);
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
    const plain: NotificationOptions & { actions?: unknown } = { ...options };
    delete plain.actions;
    new Notification(title, plain);
  } catch {
    // Trình duyệt chặn thông báo: chuông trong ứng dụng vẫn kêu.
  }
}

type TriggerCtor = new (timestamp: number) => unknown;

/** Notification Triggers (Chromium thử nghiệm): hẹn thông báo ngay trên máy, không cần mạng. */
export function notificationTriggersSupported() {
  return (
    typeof window !== 'undefined' &&
    'TimestampTrigger' in window &&
    typeof Notification !== 'undefined' &&
    'showTrigger' in Notification.prototype
  );
}

export async function scheduleTimerNotification(timer: TimerNotice & { dueAt: number }) {
  if (!notificationTriggersSupported() || notificationPermission() !== 'granted') return false;
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    if (!registration) return false;
    const Trigger = (window as unknown as { TimestampTrigger: TriggerCtor }).TimestampTrigger;
    const { title } = timerNotificationContent(timer.label);
    await registration.showNotification(title, {
      ...timerNotificationOptions(timer),
      showTrigger: new Trigger(timer.dueAt),
    } as NotificationOptions);
    return true;
  } catch {
    return false;
  }
}

export async function closeTimerNotification(timerId: string) {
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    const list =
      (await registration?.getNotifications({
        tag: timerTag(timerId),
        includeTriggered: true,
      } as GetNotificationOptions)) ?? [];
    for (const notification of list) notification.close();
  } catch {
    // Không đóng được thì người dùng tự gạt bỏ.
  }
}

function base64UrlToBytes(value: string) {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Trạng thái chuông khi khóa máy: default chưa hỏi; granted đã cho phép nhưng chưa đăng ký;
 * local chỉ kêu khi ứng dụng còn mở; push máy chủ đẩy thông báo cả khi tắt màn hình.
 */
export type PushState = 'unsupported' | 'denied' | 'default' | 'granted' | 'local' | 'push';

/** Xin quyền thông báo và đăng ký Web Push với máy chủ. */
export async function enableTimerNotifications(
  getConfig: () => Promise<{ enabled: boolean; public_key: string | null }>,
  save: (subscription: PushSubscriptionJSON) => Promise<unknown>,
): Promise<PushState> {
  if (notificationPermission() === 'unsupported') return 'unsupported';
  const permission =
    Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'default';
  const registration = await registerCookWorker();
  if (!registration || !('pushManager' in registration)) return 'local';
  try {
    const config = await getConfig();
    if (!config.enabled || !config.public_key) return 'local';
    await navigator.serviceWorker.ready;
    const key = base64UrlToBytes(config.public_key);
    let subscription = await registration.pushManager.getSubscription();
    // Máy chủ đổi khóa VAPID: đăng ký cũ không nhận được thông báo nữa, đăng ký lại.
    const current = subscription?.options?.applicationServerKey;
    if (subscription && current && !sameBytes(new Uint8Array(current), key)) {
      await subscription.unsubscribe().catch(() => false);
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    await save(subscription.toJSON());
    return 'push';
  } catch {
    return 'local';
  }
}

// --- Giữ màn hình sáng khi đang nấu ----------------------------------------------------------

type WakeLockSentinelLike = { release: () => Promise<void>; released?: boolean };

export function wakeLockSupported() {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

export async function requestWakeLock(): Promise<WakeLockSentinelLike | null> {
  if (!wakeLockSupported()) return null;
  try {
    const lock = (
      navigator as unknown as {
        wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    return await lock.request('screen');
  } catch {
    return null;
  }
}
