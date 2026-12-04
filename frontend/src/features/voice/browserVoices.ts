import type { VoiceLanguage } from '@/features/voice/textNormalize';

/**
 * Chọn giọng đọc của trình duyệt (dự phòng khi không có giọng neural): ưu tiên giọng
 * "Natural"/"Online" (Edge), giọng Google, rồi giọng cài sẵn tốt của iOS/macOS/Android.
 * Không bao giờ chọn giọng khác ngôn ngữ.
 */

// Thứ tự ưu tiên theo tên (khớp không phân biệt hoa thường, theo chuỗi con).
const PREFERRED: Record<VoiceLanguage, string[]> = {
  vi: [
    'hoaimy online (natural)',
    'namminh online (natural)',
    'natural',
    'online',
    'google tiếng việt',
    'google vietnamese',
    'linh',
    'an (enhanced)',
    'vi-vn-language',
    'vi-vn-x',
  ],
  en: [
    'aria online (natural)',
    'jenny online (natural)',
    'ava online (natural)',
    'natural',
    'online',
    'google us english',
    'samantha',
    'ava (premium)',
    'ava (enhanced)',
    'allison',
    'karen',
    'daniel',
    'google uk english female',
    'en-us-language',
    'en-us-x',
  ],
};

// Giọng "đồ chơi"/giọng hiệu ứng của macOS: đọc như máy, không bao giờ chọn trước.
const NOVELTY =
  /\b(?:albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|grandma|grandpa|rocko|shelley|flo|eddy|reed|sandy)\b/i;

const normalizeTag = (lang: string) => lang.toLowerCase().replace('_', '-');

/** Giọng có đúng ngôn ngữ không ("vi-VN", "vi_VN", "vie"…). */
export function voiceMatches(voice: SpeechSynthesisVoice, language: VoiceLanguage) {
  const tag = normalizeTag(voice.lang);
  return (
    tag === language ||
    tag.startsWith(`${language}-`) ||
    tag === (language === 'vi' ? 'vie' : 'eng')
  );
}

/** Điểm cao hơn = giọng tự nhiên hơn. */
export function scoreVoice(voice: SpeechSynthesisVoice, language: VoiceLanguage) {
  const name = voice.name.toLowerCase();
  const rank = PREFERRED[language].findIndex((part) => name.includes(part));
  let score = rank >= 0 ? (PREFERRED[language].length - rank) * 10 : 0;
  const tag = normalizeTag(voice.lang);
  if (language === 'en' && tag === 'en-us') score += 4;
  if (language === 'vi' && tag === 'vi-vn') score += 4;
  if (NOVELTY.test(voice.name)) score -= 200;
  if (voice.default) score += 1;
  return score;
}

/** Giọng tốt nhất cho `language`, hoặc null nếu máy không có giọng đúng ngôn ngữ. */
export function pickBrowserVoice(voices: readonly SpeechSynthesisVoice[], language: VoiceLanguage) {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const voice of voices) {
    if (!voiceMatches(voice, language)) continue;
    const score = scoreVoice(voice, language);
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return best;
}

export interface VoiceTuning {
  rate: number;
  pitch: number;
}

/**
 * Tốc độ/cao độ cho giọng ấm, tự nhiên. Giọng Google (mạng) vốn đọc nhanh nên chậm lại chút;
 * giữ cao độ ~1 vì nâng cao độ làm giọng nghe như máy.
 */
export function voiceTuning(
  voice: SpeechSynthesisVoice | null,
  language: VoiceLanguage,
  style: 'warm' | 'calm',
): VoiceTuning {
  const name = voice?.name.toLowerCase() ?? '';
  let rate = style === 'calm' ? 0.92 : 1;
  if (language === 'vi') rate -= 0.03;
  if (name.includes('google')) rate -= 0.05;
  if (name.includes('natural')) rate += 0.02;
  return { rate: Math.round(rate * 100) / 100, pitch: style === 'calm' ? 0.98 : 1.02 };
}
