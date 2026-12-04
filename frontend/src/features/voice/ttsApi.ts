import { apiRequest, apiStream } from '@/lib/api/client';
import type { VoiceLanguage } from '@/features/voice/textNormalize';

/** Giọng đọc neural phía máy chủ (`/api/v1/voice/*`). */
export type TtsStyle = 'warm' | 'calm';

export interface VoiceStatus {
  tts: 'neural' | 'unavailable';
  voices: Partial<Record<VoiceLanguage, string>>;
  max_chars: number;
}

export interface TtsRequest {
  text: string;
  language: VoiceLanguage;
  style: TtsStyle;
}

const UNAVAILABLE: VoiceStatus = { tts: 'unavailable', voices: {}, max_chars: 0 };

/** Dữ liệu từ API là đầu vào không tin cậy: chỉ nhận đúng dạng, còn lại coi như không có giọng. */
export function parseVoiceStatus(raw: unknown): VoiceStatus {
  if (!raw || typeof raw !== 'object') return UNAVAILABLE;
  const value = raw as Record<string, unknown>;
  if (value.tts !== 'neural') return UNAVAILABLE;
  const voices: VoiceStatus['voices'] = {};
  if (value.voices && typeof value.voices === 'object') {
    for (const lang of ['vi', 'en'] as const) {
      const name = (value.voices as Record<string, unknown>)[lang];
      if (typeof name === 'string' && name) voices[lang] = name;
    }
  }
  const maxChars =
    typeof value.max_chars === 'number' && Number.isFinite(value.max_chars) && value.max_chars > 0
      ? Math.floor(value.max_chars)
      : 400;
  return { tts: 'neural', voices, max_chars: maxChars };
}

export async function getVoiceStatus(signal?: AbortSignal): Promise<VoiceStatus> {
  return parseVoiceStatus(await apiRequest<unknown>('/voice/status', { signal }));
}

/** Lỗi khi máy chủ trả về thứ không phải âm thanh (trang HTML của proxy, JSON lạ). */
export class TtsResponseError extends Error {
  constructor() {
    super('TTS response is not audio');
    this.name = 'TtsResponseError';
  }
}

// Bộ nhớ âm thanh bền (Cache Storage) giữa các phiên: máy chủ trả âm thanh bất biến (ETag +
// immutable) nhưng trình duyệt không lưu HTTP cache cho POST. Tên không bắt đầu bằng "bep-viet-"
// để service worker không dọn mất khi cập nhật phiên bản.
const AUDIO_CACHE = 'bv-voice-tts-v1';
const AUDIO_CACHE_MAX = 300;

async function audioCacheKey(request: TtsRequest) {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const data = new TextEncoder().encode(`${request.language}|${request.style}|${request.text}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `/__voice-cache/${hex}`;
}

async function openAudioCache() {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(AUDIO_CACHE);
  } catch {
    return null;
  }
}

async function pruneAudioCache(cache: Cache) {
  const keys = await cache.keys();
  // keys() theo thứ tự thêm vào: bỏ bớt các mục cũ nhất.
  await Promise.all(
    keys.slice(0, Math.max(0, keys.length - AUDIO_CACHE_MAX)).map((key) => cache.delete(key)),
  );
}

/** Tải âm thanh cho một đoạn; lỗi (503 TTS_UNAVAILABLE, 429, 422, mạng) ném ra cho bộ đọc xử lý. */
export async function fetchSpeechAudio(request: TtsRequest, signal?: AbortSignal): Promise<Blob> {
  // Một số WebView không có Cache Storage hoặc crypto.subtle (ngữ cảnh không bảo mật): bỏ qua.
  const cache = await openAudioCache();
  const key = cache ? await audioCacheKey(request).catch(() => null) : null;
  if (cache && key) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return hit.blob();
  }
  const response = await apiStream('/voice/tts', {
    method: 'POST',
    body: JSON.stringify(request),
    headers: { Accept: 'audio/*' },
    signal,
  });
  const type = response.headers.get('Content-Type') ?? '';
  if (!type.startsWith('audio/')) throw new TtsResponseError();
  const blob = await response.blob();
  if (!blob.size) throw new TtsResponseError();
  if (cache && key) {
    const headers: Record<string, string> = { 'Content-Type': type };
    const etag = response.headers.get('ETag');
    if (etag) headers.ETag = etag;
    void cache
      .put(key, new Response(blob, { headers }))
      .then(() => pruneAudioCache(cache))
      .catch(() => undefined);
  }
  return blob;
}
