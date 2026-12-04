import { spokenUnits } from '@/features/assistant/spokenUnits';

/**
 * Chuẩn bị chữ cho giọng đọc: bỏ định dạng, đọc số/đơn vị thành lời tiếng Việt tự nhiên, tách câu
 * ngắn (câu đầu thật ngắn để bắt đầu nói nhanh) và gắn ngôn ngữ cho từng đoạn (từ tiếng Anh trong
 * câu tiếng Việt đọc bằng giọng Anh, tên món tiếng Việt trong câu tiếng Anh đọc bằng giọng Việt).
 */
export type VoiceLanguage = 'vi' | 'en';

/** Một đoạn đọc liền bằng một giọng. */
export interface SpeechPiece {
  text: string;
  lang: VoiceLanguage;
}

/** 'vi-VN', 'en-US', 'en'… → 'vi' | 'en' (mặc định tiếng Việt). */
export function toVoiceLanguage(lang: string | undefined): VoiceLanguage {
  return lang?.slice(0, 2).toLowerCase() === 'en' ? 'en' : 'vi';
}

// ---------------------------------------------------------------------------------------------
// Số thành lời tiếng Việt
// ---------------------------------------------------------------------------------------------

const VI_DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const VI_SCALES = ['', 'nghìn', 'triệu', 'tỷ'];

function belowThousand(value: number, padded: boolean) {
  const hundreds = Math.floor(value / 100);
  const tens = Math.floor((value % 100) / 10);
  const units = value % 10;
  const parts: string[] = [];
  if (hundreds > 0 || padded) parts.push(`${VI_DIGITS[hundreds]} trăm`);
  if (tens === 0) {
    if (units > 0 && (hundreds > 0 || padded)) parts.push('lẻ');
  } else if (tens === 1) {
    parts.push('mười');
  } else {
    parts.push(`${VI_DIGITS[tens]} mươi`);
  }
  if (units > 0) {
    if (units === 1 && tens >= 2) parts.push('mốt');
    else if (units === 5 && tens >= 1) parts.push('lăm');
    else if (units === 4 && tens >= 2) parts.push('tư');
    else parts.push(VI_DIGITS[units]!);
  }
  return parts.join(' ');
}

/** Đọc từng chữ số: "0901" → "không chín không một". */
export function readDigits(digits: string) {
  return [...digits].map((digit) => VI_DIGITS[Number(digit)] ?? digit).join(' ');
}

/** Số nguyên không âm thành lời: 180 → "một trăm tám mươi", 1005 → "một nghìn không trăm lẻ năm". */
export function vietnameseNumber(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) return String(value);
  if (value >= 1e12) return readDigits(String(value));
  if (value === 0) return VI_DIGITS[0]!;
  const groups: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 1000)) groups.push(rest % 1000);
  const parts: string[] = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index]!;
    if (group === 0) continue;
    const words = belowThousand(group, index !== groups.length - 1);
    parts.push(VI_SCALES[index] ? `${words} ${VI_SCALES[index]}` : words);
  }
  return parts.join(' ');
}

/** Dãy số trong câu: có số 0 đứng đầu (mã, số điện thoại, phần thập phân "05") thì đọc từng số. */
function spellNumber(digits: string) {
  if (digits.length > 1 && digits.startsWith('0')) return readDigits(digits);
  if (digits.length > 12) return readDigits(digits);
  return vietnameseNumber(Number(digits));
}

// ---------------------------------------------------------------------------------------------
// Bỏ định dạng (markdown, emoji, liên kết)
// ---------------------------------------------------------------------------------------------

function endSentence(line: string) {
  return /[.!?…:;,]$/.test(line) ? line : `${line}.`;
}

/** Bỏ markdown, emoji, URL, chú thích nguồn [1]; mỗi dòng thành một câu. */
export function stripForSpeech(text: string) {
  const plain = text
    .normalize('NFC')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
    .replace(/\s?\[\d+(?:[,\s]+\d+)*\]/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+•·]\s+/gm, '')
    .replace(/^\s*(\d{1,2})[.)]\s+/gm, '$1, ')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<![\p{L}\d])([*_])(\S(?:.*?\S)?)\1(?![\p{L}\d])/gu, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/^[ \t]*\|?[ \t:|-]*-[ \t:|-]*\|?[ \t]*$/gm, '')
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, '$1')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/\s*(?:->|→|⇒|➜)\s*/g, ', ')
    .replace(/\p{Extended_Pictographic}|‍|️|⃣/gu, '')
    .replace(/[*#`_]+/g, ' ');
  return plain
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .map(endSentence)
    .join(' ')
    .replace(/\s+([,.!?;:…])/g, '$1')
    .replace(/,\s*\./g, '.')
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Chuẩn hóa tiếng Việt
// ---------------------------------------------------------------------------------------------

// Đơn vị có thể nói "… rưỡi": "1,5 kg" → "1 kg rưỡi" → "một ki lô gam rưỡi".
const HALF_UNITS = [
  'muỗng canh',
  'muỗng cà phê',
  'thìa canh',
  'thìa cà phê',
  'kg',
  'gram',
  'gam',
  'gr',
  'g',
  'ml',
  'lít',
  'l',
  'cm',
  'tiếng',
  'giờ',
  'h',
  'phút',
  'muỗng',
  'thìa',
  'chén',
  'bát',
  'cốc',
  'ly',
  'cup',
  'tbsp',
  'tsp',
  'lạng',
  'cân',
  'ký',
  'kí',
  'quả',
  'trái',
  'củ',
];
const HALF_PATTERN = new RegExp(
  String.raw`(?<![\d.,])(\d+)(?:[.,]5|[ \t]+1\/2)(?![\d/])\s*(${HALF_UNITS.join('|')})(?!\p{L})`,
  'giu',
);
const ZERO_HALF_PATTERN = new RegExp(
  String.raw`(?<![\d.,])0[.,]5(?!\d)\s*(${HALF_UNITS.join('|')})(?!\p{L})`,
  'giu',
);

const VI_ABBREVIATIONS: [RegExp, string][] = [
  [/(?<!\p{L})v\.v\.?/giu, 'vân vân'],
  [/(?<!\p{L})vd(?=\s*[:,.]|\s)/giu, 'ví dụ'],
  [/(?<!\p{L})kcal(?!\p{L})/giu, 'ki lô ca lo'],
  [/(?<!\p{L})tp\.?\s*hcm(?!\p{L})/giu, 'thành phố Hồ Chí Minh'],
  [/(?<!\p{L})(?:muỗng|thìa)\s*cf(?!\p{L})/giu, 'muỗng cà phê'],
  [/(?<!\p{L})(?:m\.?cf|mcp)(?!\p{L})/giu, 'muỗng cà phê'],
  [/(?<=\d\s*)(?:m\.?c)(?!\p{L})/giu, 'muỗng canh'],
  [/\s&\s/g, ' và '],
  [/(?<=\p{L})\/(?=\p{L})/gu, ' hoặc '],
];

function timeWords(hours: string, minutes: string) {
  const minute = Number(minutes);
  const hour = `${Number(hours)} giờ`;
  if (minute === 0) return hour;
  if (minute === 30) return `${hour} rưỡi`;
  return `${hour} ${minute} phút`;
}

/** Đọc văn bản tiếng Việt thành lời: số, đơn vị, khoảng, phân số, giờ, ngày, tiền. */
export function normalizeVietnamese(text: string) {
  let result = text;
  for (const [pattern, replacement] of VI_ABBREVIATIONS)
    result = result.replace(pattern, replacement);

  result = result
    // Ngày tháng: "ngày 12/5", "12/5/2026".
    .replace(
      /(?<!\p{L})(ngày|hôm|mùng|mồng)\s+(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?(?!\d)/giu,
      (_m, lead: string, day: string, month: string, year?: string) =>
        `${lead} ${Number(day)} tháng ${Number(month)}${year ? ` năm ${year}` : ''}`,
    )
    .replace(
      /(?<![\d/.])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g,
      (_m, day: string, month: string, year: string) =>
        `ngày ${Number(day)} tháng ${Number(month)} năm ${year}`,
    )
    // Giờ: "7:30" → "7 giờ rưỡi".
    .replace(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g, (_m, h: string, m: string) =>
      timeWords(h, m),
    )
    // Tiền: "50k" → "50 nghìn", "35.000đ" → "35.000 đồng".
    .replace(/(\d)\s*k(?![\p{L}\d])/giu, '$1 nghìn')
    .replace(/(\d)\s*(?:vnđ|vnd|đ)(?!\p{L})/giu, '$1 đồng')
    .replace(/(\d)\s*W(?!\p{L})/gu, '$1 oát')
    // "1,5 kg" → "1 kg rưỡi"; "0,5 lít" → "nửa lít".
    .replace(ZERO_HALF_PATTERN, '1/2 $1')
    .replace(HALF_PATTERN, '$1 $2 rưỡi')
    // "1/2" đứng riêng → "một nửa" (spokenUnits đã đọc "1/2 muỗng" thành "nửa muỗng").
    .replace(/(?<![\d/.,]|\d[ \t])1\/2(?![\d/])(?!\s*\p{L})/gu, 'một nửa')
    // Thứ tự: "thứ 1" → "thứ nhất", "thứ 4" → "thứ tư".
    .replace(/(?<!\p{L})(thứ)\s+1(?!\d)/giu, '$1 nhất')
    .replace(/(?<!\p{L})(thứ)\s+4(?!\d)/giu, '$1 tư');

  result = spokenUnits(result, 'vi');
  // "x2" → "nhân 2" đã xử lý; còn "2x" (gấp đôi) đọc là "2 lần".
  result = result.replace(/(\d)x(?![\p{L}\d])/gu, '$1 lần');
  // Số còn lại thành lời. Phần sau "phẩy" đọc như số ("1 phẩy 25" → "một phẩy hai mươi lăm").
  return result.replace(/\d+/g, (digits) => spellNumber(digits)).replace(/\s{2,}/g, ' ');
}

/** Tiếng Anh: đơn vị, nhiệt độ, khoảng số; chữ số để nguyên (giọng Anh đọc tốt). */
function normalizeEnglish(text: string) {
  return spokenUnits(text.replace(/\s&\s/g, ' and '), 'en').replace(/\s{2,}/g, ' ');
}

/** Văn bản (có thể là markdown) → lời đọc đã chuẩn hóa, chưa tách câu. */
export function normalizeForSpeech(text: string, language: VoiceLanguage) {
  const plain = stripForSpeech(text);
  const spoken = language === 'vi' ? normalizeVietnamese(plain) : normalizeEnglish(plain);
  return spoken.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------------------------
// Tách câu
// ---------------------------------------------------------------------------------------------

export interface ChunkOptions {
  /** Câu đầu tiên ngắn để giọng đọc bắt đầu nhanh. */
  firstMax?: number;
  /** Giới hạn mỗi đoạn (Chrome tự dừng giọng đọc sau ~15 giây). */
  max?: number;
}

export const FIRST_CHUNK_MAX = 90;
export const CHUNK_MAX = 170;

/** Cắt một câu dài theo dấu phẩy, rồi theo khoảng trắng gần giới hạn nhất. */
function splitLong(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const parts: string[] = [];
  let current = '';
  for (const clause of sentence.split(/(?<=[,;:])\s+/)) {
    if (current && current.length + clause.length + 1 > max) {
      parts.push(current);
      current = '';
    }
    current = current ? `${current} ${clause}` : clause;
  }
  if (current) parts.push(current);
  return parts.flatMap((part) => {
    if (part.length <= max) return [part];
    const words: string[] = [];
    let line = '';
    for (const word of part.split(' ')) {
      if (line && line.length + word.length + 1 > max) {
        words.push(line);
        line = '';
      }
      line = line ? `${line} ${word}` : word;
    }
    if (line) words.push(line);
    return words;
  });
}

/** Các câu hoàn chỉnh (giữ dấu câu). */
export function splitSentences(text: string) {
  return text
    .split(/(?<=[.!?…;])\s+/)
    .map((part) => part.trim())
    .filter((part) => /[\p{L}\p{N}]/u.test(part));
}

/**
 * Chia lời đọc thành các đoạn: đoạn đầu ≤ `firstMax` (bắt đầu nói ngay), các đoạn sau gộp câu
 * ngắn tới `max` để đỡ số lần gọi giọng đọc nhưng không vượt ngưỡng tự dừng của Chrome.
 */
export function splitIntoSpeechChunks(text: string, options: ChunkOptions = {}) {
  const firstMax = options.firstMax ?? FIRST_CHUNK_MAX;
  const max = options.max ?? CHUNK_MAX;
  const chunks: string[] = [];
  let current = '';
  for (const sentence of splitSentences(text)) {
    const limit = chunks.length === 0 && !current ? firstMax : max;
    const pieces = splitLong(sentence, limit);
    for (const piece of pieces) {
      if (chunks.length === 0 && !current) {
        chunks.push(piece);
        continue;
      }
      if (current && current.length + piece.length + 1 > max) {
        chunks.push(current);
        current = '';
      }
      current = current ? `${current} ${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// ---------------------------------------------------------------------------------------------
// Tách ngôn ngữ
// ---------------------------------------------------------------------------------------------

const VI_MARKS = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
// Từ tiếng Anh/Pháp mượn có dấu: trong câu tiếng Anh vẫn đọc giọng Anh.
const EN_ACCENTED = new Set([
  'café',
  'sauté',
  'sautéed',
  'purée',
  'entrée',
  'flambé',
  'crème',
  'brûlée',
  'consommé',
  'soufflé',
  'jalapeño',
  'piña',
  'déjà',
]);
// Âm tiết tiếng Việt viết không dấu: phụ âm đầu + vần + phụ âm cuối hợp lệ.
const VI_SYLLABLE = new RegExp(
  '^(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])?' +
    '(?:ieu|yeu|oai|oay|oeo|uay|uoi|uou|uya|uye|uyu|ai|ao|au|ay|eo|eu|ia|ie|iu|oa|oe|oi|oo|ua|ue|ui|uo|uu|uy|ya|ye|[aeiouy])' +
    '(?:ch|ng|nh|[cmnpt])?$',
);
// Từ tiếng Anh hay gặp trong bếp nhưng trông như âm tiết Việt không dấu.
const EN_LOOKALIKES = new Set(['pan', 'pie', 'oven', 'mix', 'set', 'top', 'hot', 'pot', 'nut']);

export function isVietnameseSyllable(word: string) {
  return VI_SYLLABLE.test(word.toLowerCase());
}

/** Ngôn ngữ của một từ trong câu có ngôn ngữ chính `base`; null = trung tính (theo câu). */
export function wordLanguage(word: string, base: VoiceLanguage): VoiceLanguage | null {
  const lower = word.toLowerCase();
  if (EN_ACCENTED.has(lower)) return 'en';
  if (VI_MARKS.test(word)) return 'vi';
  if (word.length < 2) return null;
  // Viết tắt in hoa (BBQ, MSG, VN): giữ theo câu.
  if (word.length <= 4 && word === word.toUpperCase()) return null;
  if (base === 'en') return 'en';
  if (/[^a-z]/.test(lower)) return 'en';
  if (EN_LOOKALIKES.has(lower)) return 'en';
  return isVietnameseSyllable(lower) ? 'vi' : 'en';
}

/**
 * Gắn ngôn ngữ cho từng đoạn: "Cho bơ vào air fryer, nướng mười phút." →
 * [vi "Cho bơ vào", en "air fryer,", vi "nướng mười phút."].
 * Trong câu tiếng Anh, một từ không dấu kẹp giữa hai từ tiếng Việt vẫn theo giọng Việt
 * ("Bánh mì thit nướng").
 */
export function segmentLanguages(text: string, base: VoiceLanguage): SpeechPiece[] {
  const tokens = text.match(/[\p{L}\p{M}][\p{L}\p{M}'’]*|[^\p{L}\p{M}]+/gu) ?? [];
  const tagged = tokens.map((token) => ({
    token,
    lang: /\p{L}/u.test(token) ? wordLanguage(token.replace(/['’]s$/, ''), base) : null,
  }));
  // Từ kẹp giữa hai từ cùng ngôn ngữ phụ (khác `base`) đi theo hai từ đó.
  const words = tagged.filter((item) => item.lang !== null || /\p{L}/u.test(item.token));
  for (let index = 1; index < words.length - 1; index += 1) {
    const before = words[index - 1]!.lang;
    const after = words[index + 1]!.lang;
    const middle = words[index]!;
    if (!before || before !== after || before === base || middle.lang === before) continue;
    // Chỉ kéo theo từ "lưỡng tính": từ có dấu tiếng Việt không bao giờ đọc bằng giọng Anh.
    const plausible =
      before === 'vi' ? isVietnameseSyllable(middle.token) : !VI_MARKS.test(middle.token);
    if (plausible) middle.lang = before;
  }
  const pieces: SpeechPiece[] = [];
  let current: SpeechPiece | null = null;
  let pending = '';
  for (const { token, lang } of tagged) {
    if (lang === null) {
      if (current) current.text += token;
      else pending += token;
      continue;
    }
    if (!current) {
      current = { text: pending + token, lang };
      pending = '';
    } else if (lang === current.lang) {
      current.text += token;
    } else {
      // Dấu câu đứng sau từ trước thuộc về đoạn trước; khoảng trắng bị bỏ.
      pieces.push(current);
      current = { text: token, lang };
    }
  }
  if (current) pieces.push(current);
  else if (pending.trim()) pieces.push({ text: pending, lang: base });
  return pieces
    .map((piece) => ({ ...piece, text: piece.text.trim() }))
    .filter((piece) => /[\p{L}\p{N}]/u.test(piece.text));
}

/** Toàn bộ quy trình: chuẩn hóa → tách đoạn → gắn ngôn ngữ. */
export function prepareSpeech(
  text: string,
  language: VoiceLanguage,
  options: ChunkOptions = {},
): SpeechPiece[] {
  return splitIntoSpeechChunks(normalizeForSpeech(text, language), options).flatMap((chunk) =>
    segmentLanguages(chunk, language),
  );
}
