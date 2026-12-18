import {
  foldVietnamese,
  wordsToDigits,
  isAsciiText,
  parseClockTime,
  parseSpokenDuration,
  stripDurations,
  type ClockTarget,
} from '@/features/cooking/durations';

export type TimerSpec = { seconds: number; label?: string };
export type AdjustMode = 'add' | 'subtract' | 'set';

/** Hiểu câu người dùng nói khi đang nấu: "xong rồi", "chưa xong", "nhắc tôi sau 10 phút"… */
export type VoiceCommand =
  /** Đặt một chuông; `seconds` null = dùng thời lượng ghi trong bước. `clock`: hẹn theo giờ. */
  | { type: 'timer'; seconds: number | null; label?: string; clock?: ClockTarget }
  /** Nhiều chuông trong một câu: "hẹn 10 phút luộc trứng và 25 phút hầm xương". */
  | { type: 'timers'; timers: TimerSpec[] }
  /** Chỉnh chuông đang chạy: thêm/bớt `seconds`, hoặc đổi thời gian còn lại thành `seconds`. */
  | { type: 'adjustTimer'; mode: AdjustMode; seconds: number; target?: string }
  | { type: 'cancelTimer'; all: boolean; target?: string }
  | { type: 'stopAlarm' }
  | { type: 'timerStatus'; target?: string }
  /** "Dừng đi", "im đi", "stop": rồng im ngay (chuông đang kêu thì tắt chuông). */
  | { type: 'stopSpeaking' }
  | { type: 'done' }
  | { type: 'notDone' }
  | { type: 'repeat' }
  | { type: 'back' }
  | { type: 'ingredients' }
  | { type: 'pause' }
  | { type: 'exit' }
  /** Nhảy tới bước số `step` của món (đếm như trên màn hình: sơ chế + thực hiện, từ 1). */
  | { type: 'goto'; step: number | 'first' | 'last' }
  /** Hỏi định lượng một nguyên liệu: `item` là dòng nguyên liệu khớp ("Muối: 1 muỗng cà phê"). */
  | { type: 'amount'; item: string }
  /** Đổi khẩu phần ("nấu cho 6 người"). */
  | { type: 'servings'; servings: number }
  | { type: 'question'; text: string }
  | { type: 'unknown' };

const PHRASES = {
  // Chắc chắn là hẹn giờ, kể cả khi chưa nói thời lượng ("hẹn giờ cho bước này").
  timer: [
    'hẹn',
    'hẹn giờ',
    'đặt giờ',
    'bấm giờ',
    'báo thức',
    'đặt chuông',
    'hẹn chuông',
    'đếm ngược',
    'canh giờ',
    'canh giùm',
    'canh giúp',
    'canh hộ',
    'canh dùm',
    'nhắc tôi',
    'nhắc mình',
    'nhắc em',
    'nhắc anh',
    'nhắc chị',
    'nhắc nhé',
    'nhắc giúp',
    'gọi tôi',
    'gọi mình',
    'báo tôi',
    'báo mình',
    'báo em',
    'báo giúp',
    'timer',
    'remind me',
    'alarm',
    'countdown',
    'count down',
  ],
  // Chỉ là hẹn giờ khi có kèm thời lượng hoặc mốc giờ ("để 20 phút hầm xương").
  timerWeak: ['nhắc', 'báo', 'gọi', 'canh', 'để', 'đặt', 'set', 'call me', 'tell me', 'ping me'],
  stopAlarm: [
    'tắt chuông',
    'tắt báo thức',
    'dừng chuông',
    'tắt chuông đi',
    'stop alarm',
    'stop the alarm',
  ],
  timerStatus: [
    'còn bao lâu',
    'còn mấy phút',
    'còn bao nhiêu phút',
    'còn bao nhiêu thời gian',
    'mấy phút nữa',
    'bao lâu nữa',
    'hết giờ chưa',
    'còn lâu không',
    'còn lâu nữa không',
    'how long left',
    'how much time',
    'time left',
  ],
  exit: [
    'thoát',
    'kết thúc nấu',
    'thoát chế độ',
    'ra ngoài',
    'dừng nấu',
    'không nấu nữa',
    'thôi không nấu',
    'tắt chế độ nấu',
    'exit',
    'quit cooking',
    'stop cooking',
  ],
  pause: [
    'tạm dừng',
    'dừng nghe',
    'đừng nghe',
    'im lặng',
    'tắt mic',
    'tắt micro',
    'ngừng nghe',
    'thôi nghe',
    'tắt giọng',
    'stop listening',
    'pause',
  ],
  back: ['quay lại', 'bước trước', 'lùi lại', 'trở lại', 'go back', 'previous', 'back'],
  repeat: [
    'đọc lại',
    'nhắc lại',
    'lặp lại',
    'nói lại',
    'đọc lại đi',
    'gì cơ',
    'sao cơ',
    'hả',
    'nghe không rõ',
    'chưa nghe rõ',
    'không nghe rõ',
    'nói chậm lại',
    'đọc tiếp',
    'nói tiếp',
    'đọc bước này',
    'repeat',
    'say again',
    'say that again',
    'pardon',
    'what',
  ],
  ingredients: [
    'nguyên liệu',
    'cần những gì',
    'cần gì',
    'chuẩn bị gì',
    'cần chuẩn bị',
    'cần có gì',
    'đồ cần',
    'thành phần',
    'ingredients',
    'what do i need',
  ],
  notDone: [
    'chưa xong',
    'chưa được',
    'chưa làm xong',
    'chưa kịp',
    'chưa đâu',
    'đợi chút',
    'đợi tí',
    'đợi đã',
    'chờ chút',
    'chờ tí',
    'chờ đã',
    'từ từ',
    'khoan',
    'not yet',
    'not done',
    'wait',
    'hold on',
    'one moment',
  ],
  done: [
    'xong rồi',
    'xong',
    'làm xong',
    'rồi',
    'được rồi',
    'ok',
    'oke',
    'okay',
    'tiếp',
    'tiếp đi',
    'tiếp theo',
    'bước tiếp',
    'bước tiếp theo',
    'làm tiếp',
    'sang bước',
    'chuyển bước',
    'qua bước',
    'bước kế',
    'bước sau',
    'tiếp tục',
    'done',
    'finished',
    'next',
    'next step',
    'ready',
  ],
};

// Trả lời một từ khi được hỏi "xong chưa?".
const BARE_NOT_DONE = new Set(['chưa', 'không', 'no', 'nope']);
const QUESTION_CUES = [
  'sao',
  'thế nào',
  'như nào',
  'làm sao',
  'bao nhiêu',
  'bao lâu',
  'có được không',
  'được không',
  'có nên',
  'nên',
  'tại sao',
  'vì sao',
  'là gì',
  'gì',
  'nếu',
  'thay bằng',
  'thay thế',
  'bị',
  'how',
  'what',
  'why',
  'can i',
  'should',
  'instead',
];

// "Nguyên liệu này thay bằng gì?" là câu hỏi, không phải yêu cầu đọc danh sách.
const SUBSTITUTE = [
  'thay',
  'thay bằng',
  'thay thế',
  'bị',
  'hết',
  'không có',
  'instead',
  'substitute',
];

const STRONG_DONE = [
  'xong rồi',
  'làm xong',
  'đã xong',
  'xong bước',
  'xong phần',
  'xong hết',
  'i m done',
  'all done',
  'finished it',
];

// --- Dừng nói ------------------------------------------------------------------------------
// Cả câu (sau khi bỏ lời gọi và tiểu từ) phải là lệnh dừng: "thôi xong rồi" không phải lệnh dừng.
const STOP_SPEAKING = new Set([
  'dừng',
  'thôi',
  'im',
  'nín',
  'ngừng',
  'ngừng nói',
  'đừng nói',
  'thôi đừng nói',
  'thôi im',
  'thôi dừng',
  'thôi ngừng nói',
  'đủ rồi',
  'thôi đủ rồi',
  'tắt',
  'stop',
  'stop it',
  'stop talking',
  'be quiet',
  'quiet',
  'shush',
  'shut up',
  'enough',
  'that s enough',
]);
const STOP_LEAD = new Set(['ê', 'này', 'ơi', 'rồng', 'chú', 'bạn', 'ok', 'okay', 'hey', 'please']);
const STOP_TAIL = new Set([
  'đi',
  'lại',
  'nữa',
  'nha',
  'nhé',
  'nhe',
  'nhá',
  'ạ',
  'nào',
  'mà',
  'ngay',
  'please',
  'now',
  'giùm',
  'giúp',
  'bạn',
  'rồng',
  'ơi',
]);
// Ngắt lời khi rồng đang nói: chỉ nhận vài từ khóa dừng ở cuối câu nghe được.
const BARGE_IN = [
  'dừng',
  'dừng lại',
  'dừng đi',
  'im đi',
  'ngừng nói',
  'ngừng lại',
  'đừng nói nữa',
  'thôi',
  'đủ rồi',
  'tắt đi',
  'stop',
  'be quiet',
  'shut up',
];

// --- Hẹn giờ: hủy, chỉnh, nhãn ---------------------------------------------------------------
const CANCEL_VERBS = [
  'hủy',
  'huỷ',
  'bỏ',
  'xóa',
  'xoá',
  'dẹp',
  'tắt',
  'dừng',
  'cancel',
  'delete',
  'remove',
  'clear',
  'stop',
];
const TIMER_NOUNS = [
  'hẹn giờ',
  'chuông',
  'đồng hồ',
  'báo thức',
  'timer',
  'timers',
  'alarm',
  'alarms',
  'countdown',
];
const ALL_WORDS = ['hết', 'tất cả', 'toàn bộ', 'mọi', 'các', 'all', 'every', 'everything'];
const NEW_TIMER = [
  'chuông mới',
  'một chuông',
  'cái chuông',
  'thêm chuông',
  'thêm một chuông',
  'another timer',
  'new timer',
  'second timer',
];
const ADJUST_WORDS: Record<AdjustMode, string[]> = {
  subtract: [
    'bớt',
    'giảm',
    'trừ',
    'trừ đi',
    'rút ngắn',
    'less',
    'fewer',
    'take off',
    'minus',
    'subtract',
  ],
  set: [],
  add: ['thêm', 'cộng', 'cộng thêm', 'gia hạn', 'add', 'more', 'extra', 'another', 'plus'],
};
const SET_PATTERN =
  /(^|\s)(đổi|chỉnh|sửa|đặt lại|change|make|reset)(\s+\S+){0,3}?\s+(thành|còn|to|it)(\s|$)/u;
const SET_PATTERN_ASCII =
  /(^|\s)(doi|chinh|sua|dat lai|change|make|reset)(\s+\S+){0,3}?\s+(thanh|con|to|it)(\s|$)/u;

// Từ đệm/từ lệnh bỏ đi khi lấy nhãn chuông ("15 phút nữa nhắc mình tắt bếp" → "tắt bếp").
const LABEL_PHRASES = [
  'hẹn giờ',
  'đặt giờ',
  'bấm giờ',
  'báo thức',
  'đặt chuông',
  'hẹn chuông',
  'đếm ngược',
  'đồng hồ',
  'canh giờ',
  'canh giùm',
  'canh giúp',
  'canh hộ',
  'canh dùm',
  'làm ơn',
  'set a timer',
  'remind me',
  'call me',
  'tell me',
  'ping me',
  'count down',
];
const LABEL_DROP = [
  'hẹn',
  'giờ',
  'đặt',
  'bấm',
  'báo',
  'thức',
  'nhắc',
  'gọi',
  'để',
  'cho',
  'giùm',
  'giúp',
  'hộ',
  'dùm',
  'mình',
  'tôi',
  'tui',
  'tớ',
  'em',
  'anh',
  'chị',
  'bạn',
  'nhé',
  'nha',
  'nhá',
  'nhe',
  'nhen',
  'đi',
  'ạ',
  'à',
  'nữa',
  'sau',
  'trong',
  'khoảng',
  'tầm',
  'chừng',
  'lúc',
  'vào',
  'với',
  'ơi',
  'rồng',
  'chú',
  'hãy',
  'được',
  'cái',
  'chuông',
  'phút',
  'giây',
  'tiếng',
  'rưỡi',
  'nửa',
  'khi',
  'là',
  'thì',
  'xong',
  'rồi',
  'đang',
  'một',
  'mới',
  'nhắc',
  'the',
  'a',
  'an',
  'for',
  'in',
  // Không bỏ 'me' đơn lẻ: tiếng Việt là quả me ("remind me" đã bị bỏ theo cụm ở trên).
  'set',
  'timer',
  'remind',
  'alarm',
  'please',
  'to',
  'of',
  'my',
  'countdown',
  'start',
  'minutes',
  'minute',
  'hours',
  'hour',
  'seconds',
  'second',
  'mins',
  'min',
  'when',
  'it',
  'is',
  'ok',
  'okay',
];
const TARGET_DROP = [
  'thêm',
  'cộng',
  'bớt',
  'giảm',
  'trừ',
  'rút',
  'ngắn',
  'đổi',
  'chỉnh',
  'sửa',
  'thành',
  'còn',
  'lại',
  'hủy',
  'huỷ',
  'bỏ',
  'xóa',
  'xoá',
  'dẹp',
  'tắt',
  'dừng',
  'hết',
  'tất',
  'cả',
  'toàn',
  'bộ',
  'các',
  'mọi',
  'bao',
  'lâu',
  'mấy',
  'nhiêu',
  'thời',
  'gian',
  'của',
  'rồi',
  'gia',
  'hạn',
  'cancel',
  'delete',
  'remove',
  'clear',
  'stop',
  'add',
  'more',
  'less',
  'fewer',
  'change',
  'make',
  'take',
  'off',
  'how',
  'long',
  'left',
  'much',
  'time',
  'there',
  'all',
  'every',
  'extra',
  'another',
  'plus',
  'minus',
  'timers',
  'alarms',
  'reset',
];
const STEP_ONLY = new Set(['bước này', 'bước', 'cho bước này', 'this step', 'step']);

export function normalizeSpeech(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Câu gõ không dấu ("hen 10p", "dung lai") so với cụm từ đã bỏ dấu.
function has(text: string, phrases: string[]) {
  const padded = ` ${text} `;
  const ascii = isAsciiText(text);
  return phrases.some(
    (phrase) =>
      padded.includes(` ${phrase} `) || (ascii && padded.includes(` ${foldVietnamese(phrase)} `)),
  );
}

function inSet(value: string, set: Set<string>, ascii: boolean) {
  if (set.has(value)) return true;
  if (!ascii) return false;
  for (const item of set) if (foldVietnamese(item) === value) return true;
  return false;
}

/** "Dừng đi", "thôi đừng nói nữa", "rồng ơi im đi nha", "stop", "be quiet"… */
export function isStopSpeaking(raw: string) {
  const text = normalizeSpeech(raw);
  const ascii = isAsciiText(text);
  const words = text.split(' ');
  while (words.length > 1 && inSet(words[0]!, STOP_LEAD, ascii)) words.shift();
  while (words.length > 1 && inSet(words.at(-1)!, STOP_TAIL, ascii)) words.pop();
  return words.length <= 4 && inSet(words.join(' '), STOP_SPEAKING, ascii);
}

/**
 * Ngắt lời khi rồng đang nói: micro nghe cả tiếng rồng, nên chỉ nhận từ khóa dừng nằm ở cuối
 * câu nghe được VÀ không có trong câu rồng đang đọc (tránh tự nghe tiếng mình mà dừng).
 */
export function isBargeInStop(heard: string, speaking: string) {
  const tail = ` ${normalizeSpeech(heard).split(' ').slice(-4).join(' ')} `;
  const said = ` ${normalizeSpeech(speaking)} `;
  return BARGE_IN.some((phrase) => tail.includes(` ${phrase} `) && !said.includes(` ${phrase} `));
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Phần còn lại của câu sau khi bỏ thời lượng, mốc giờ và từ lệnh/từ đệm. */
function remainder(segment: string, drop: string[]) {
  let text = ` ${stripDurations(segment)} `;
  const ascii = isAsciiText(text);
  const fold = (value: string) => (ascii ? foldVietnamese(value) : value);
  for (const phrase of [...LABEL_PHRASES, ...TIMER_NOUNS].sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(` ${fold(phrase)} `, ' ');
  }
  text = text.replace(/^\s*canh\s/u, ' ');
  const dropped = new Set(drop.map(fold));
  return text
    .split(' ')
    .filter((word) => /\p{L}/u.test(word) && !dropped.has(word))
    .join(' ');
}

/** Nhãn chuông lấy từ câu nói ("để 20 phút hầm xương" → "Hầm xương"); không có thì undefined. */
export function timerLabel(segment: string) {
  const label = remainder(segment, LABEL_DROP);
  if (!label || label.split(' ').length > 6 || STEP_ONLY.has(label)) return undefined;
  return capitalize(label);
}

/** Tên chuông người dùng nhắc tới ("thêm 5 phút cho nồi xương" → "nồi xương"). */
function timerTarget(text: string) {
  const target = remainder(text, [...LABEL_DROP, ...TARGET_DROP]);
  return target && target.split(' ').length <= 6 ? target : undefined;
}

// Từ "thêm/bớt" phải đứng sát con số ("thêm 5 phút", "5 more minutes"), để "nêm thêm muối rồi
// đun 5 phút" không bị hiểu là chỉnh chuông.
function nearNumber(text: string, phrases: string[]) {
  const ascii = isAsciiText(text);
  const tokens = wordsToDigits(text).split(' ');
  const numbers = tokens.flatMap((token, index) => (/^\d/.test(token) ? [index] : []));
  return phrases.some((phrase) => {
    const parts = (ascii ? foldVietnamese(phrase) : phrase).split(' ');
    return tokens.some(
      (_, index) =>
        parts.every((part, offset) => tokens[index + offset] === part) &&
        numbers.some((at) => at - (index + parts.length - 1) <= 3 && index - at <= 2),
    );
  });
}

function adjustMode(text: string): AdjustMode | null {
  const ascii = isAsciiText(text);
  if (nearNumber(text, ADJUST_WORDS.subtract)) return 'subtract';
  if ((ascii ? SET_PATTERN_ASCII : SET_PATTERN).test(text)) return 'set';
  if (nearNumber(text, ADJUST_WORDS.add)) return 'add';
  return null;
}

function cancelCommand(text: string, seconds: number | null): VoiceCommand | null {
  if (!has(text, CANCEL_VERBS) || !has(text, TIMER_NOUNS)) return null;
  // "Bỏ cá vào rồi hẹn giờ 10 phút" là đặt chuông; chỉ "hủy/xóa" mới chắc là hủy.
  if (seconds && !has(text, ['hủy', 'huỷ', 'xóa', 'xoá', 'cancel', 'delete', 'remove']))
    return null;
  const all = has(text, ALL_WORDS);
  const target = all ? undefined : timerTarget(text);
  // "Tắt chuông" (không nêu chuông nào) là tắt chuông đang kêu.
  if (!all && !target && has(text, ['tắt', 'dừng', 'stop']) && !has(text, ['hẹn giờ', 'timer'])) {
    return { type: 'stopAlarm' };
  }
  return target ? { type: 'cancelTimer', all, target } : { type: 'cancelTimer', all };
}

function timerCommand(raw: string, text: string, now: Date): VoiceCommand | null {
  const seconds = parseSpokenDuration(raw);
  const clock = seconds ? null : parseClockTime(raw, now);
  // Chỉ nói thời lượng/mốc giờ ("15 phút", "1 tiếng 15", "lúc 19h30") cũng là hẹn giờ.
  const bare =
    (seconds !== null || clock !== null) &&
    !remainder(raw, LABEL_DROP) &&
    !has(text, ['nữa', 'more', 'extra', 'another']);
  const strong = has(text, PHRASES.timer);
  if (!strong && !bare && !((seconds || clock) && has(text, PHRASES.timerWeak))) return null;
  if (clock) {
    const label = timerLabel(raw);
    return label
      ? { type: 'timer', seconds: clock.seconds, clock, label }
      : { type: 'timer', seconds: clock.seconds, clock };
  }
  // Nhiều chuông: "hẹn 10 phút luộc trứng và 25 phút hầm xương".
  const timed = normalizeSpeech(raw.replace(/[,;]/g, ' và '))
    .split(/\s(?:và|với|and|va|voi)\s/u)
    .flatMap<TimerSpec>((part) => {
      const partSeconds = parseSpokenDuration(part);
      const label = timerLabel(part);
      if (partSeconds === null) return [];
      return label ? [{ seconds: partSeconds, label }] : [{ seconds: partSeconds }];
    });
  if (timed.length >= 2 && timed.some((part) => part.label))
    return { type: 'timers', timers: timed };
  const label = seconds !== null ? timerLabel(raw) : undefined;
  return label ? { type: 'timer', seconds, label } : { type: 'timer', seconds };
}

// Câu nhắc tới chuông/bước: dù hỏi kiểu "được không?" vẫn là yêu cầu làm việc (phụ bếp xử lý).
const ACTION_HINTS = [
  'chuông',
  'hẹn',
  'nhắc',
  'báo thức',
  'canh giờ',
  'bước tiếp',
  'bước sau',
  'bước trước',
  'sang bước',
  'qua bước',
  'quay lại',
  'timer',
  'alarm',
  'remind',
  'next step',
  'go back',
  'previous step',
];
// "chuẩn bị", "thiết bị": chữ "bị" ở đây không phải dấu hiệu câu hỏi ("cá bị dính chảo").
const NOT_QUESTION_BI = new Set(['chuẩn', 'thiết', 'trang']);

/**
 * Câu hỏi tự do ("không có me thì thay bằng gì?", "lửa to hay nhỏ?") — gửi thẳng Chú Rồng trả
 * lời. Câu có thời lượng hoặc nhắc tới chuông/bước thì không tính (để phụ bếp làm hành động).
 */
export function isFreeQuestion(raw: string) {
  const words = normalizeSpeech(raw).split(' ');
  const text = words
    .filter((word, index) => !(word === 'bị' && NOT_QUESTION_BI.has(words[index - 1] ?? '')))
    .join(' ');
  if (parseSpokenDuration(raw) !== null || has(text, ACTION_HINTS)) return false;
  return raw.includes('?') || (words.length >= 3 && has(text, QUESTION_CUES));
}

// --- Làm sạch lời nhận dạng -----------------------------------------------------------------
// Lỗi nhận dạng giọng nói tiếng Việt hay gặp (giọng miền, phụ âm cuối, số + đơn vị dính nhau).
const END = String.raw`(?=[^\p{L}\p{N}]|$)`;
const ASR_FIXES: [RegExp, string][] = [
  [
    new RegExp(String.raw`(^|\s)(?:song|xông|sông|xog)\s+(?:rồi|dồi|rùi|roi)${END}`, 'gu'),
    '$1xong rồi',
  ],
  [
    new RegExp(String.raw`(^|\s)(xong|được|đủ|ok|chín|sôi)\s+(?:dồi|rùi|rầu)${END}`, 'gu'),
    '$1$2 rồi',
  ],
  [new RegExp(String.raw`(^|\s)típ${END}`, 'gu'), '$1tiếp'],
  [new RegExp(String.raw`(\d)\s*(?:phúc|phú|phốt|phít)${END}`, 'gu'), '$1 phút'],
  [new RegExp(String.raw`(\d)\s*tiến${END}`, 'gu'), '$1 tiếng'],
  [new RegExp(String.raw`(^|\s)hẹn\s+(?:dờ|giơ|rờ|zờ|dơ)${END}`, 'gu'), '$1hẹn giờ'],
  [new RegExp(String.raw`(^|\s)độc\s+lại${END}`, 'gu'), '$1đọc lại'],
  [new RegExp(String.raw`(^|\s)(?:bướt|bướn|bứơc)${END}`, 'gu'), '$1bước'],
  [new RegExp(String.raw`(^|\s)(?:ô kê|ô kề|ô kế|ô cê|okê|o kê|ô kay|oke)${END}`, 'gu'), '$1ok'],
  [new RegExp(String.raw`(^|\s)hông${END}`, 'gu'), '$1không'],
];
// Lời gọi và từ đệm ở đầu câu ("Rồng ơi", "ờ", "à mà"): bỏ đi trước khi hiểu lệnh.
const LEAD_FILLER =
  /^(?:(?:chú\s+|chu\s+)?(?:rồng|rong)(?:\s+(?:ơi|oi))?|(?:bạn|ban|em|anh|chị|chi|phụ bếp|phu bep)\s+(?:ơi|oi)|ê|này|nè|ừm|ừ|ờ|ơ|à mà|à|hừm|um|uh|hey|ok google)(?:[\s,.!]+|$)/u;

/** Câu người dùng sau khi sửa lỗi nhận dạng hay gặp và bỏ lời gọi/từ đệm ở đầu câu. */
export function cleanUtterance(raw: string) {
  let text = raw.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of ASR_FIXES) text = text.replace(pattern, replacement);
  for (let guard = 0; guard < 4; guard += 1) {
    const next = text.replace(LEAD_FILLER, '').trim();
    if (next === text || !/[\p{L}\p{N}]/u.test(next)) break;
    text = next;
  }
  return text;
}

// Tiểu từ lịch sự không mang nghĩa lệnh: không tính khi đếm độ dài câu.
const PARTICLES = new Set([
  'nhé',
  'nha',
  'nhá',
  'nhe',
  'nhen',
  'đi',
  'ạ',
  'à',
  'với',
  'giúp',
  'giùm',
  'dùm',
  'hộ',
  'mình',
  'tôi',
  'tui',
  'em',
  'cho',
  'bạn',
  'rồng',
  'ơi',
  'làm',
  'ơn',
  'cái',
  'nào',
  'please',
]);

/** Số từ mang nghĩa trong câu (bỏ tiểu từ lịch sự, lời gọi) — để quyết định xử lý tại chỗ. */
export function coreWordCount(raw: string) {
  const words = normalizeSpeech(cleanUtterance(raw)).split(' ').filter(Boolean);
  const ascii = isAsciiText(words.join(' '));
  return words.filter((word) => !inSet(word, PARTICLES, ascii)).length;
}

// --- Số đọc bằng chữ (bước 3, 6 người) ------------------------------------------------------
const NUMBER_WORDS: Record<string, number> = {
  một: 1,
  mốt: 1,
  hai: 2,
  ba: 3,
  bốn: 4,
  tư: 4,
  năm: 5,
  lăm: 5,
  sáu: 6,
  bảy: 7,
  bẩy: 7,
  tám: 8,
  chín: 9,
  mười: 10,
  mot: 1,
  bon: 4,
  nam: 5,
  bay: 7,
  tam: 8,
  chin: 9,
  muoi: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};
const TENS_WORDS = new Set(['mươi', 'chục', 'muoi', 'chuc']);

/** Đọc một số ở vị trí `at` ("3", "ba", "mười hai", "hai mươi"); trả về giá trị và số từ đã dùng. */
function readNumber(tokens: string[], at: number): { value: number; size: number } | null {
  const token = tokens[at];
  if (!token) return null;
  if (/^\d{1,3}$/.test(token)) return { value: Number(token), size: 1 };
  const first = NUMBER_WORDS[token];
  if (first === undefined) return null;
  const next = tokens[at + 1];
  const unit = next !== undefined ? NUMBER_WORDS[next] : undefined;
  if (first === 10) {
    return unit !== undefined && unit < 10 ? { value: 10 + unit, size: 2 } : { value: 10, size: 1 };
  }
  if (first < 10 && next !== undefined && TENS_WORDS.has(next)) {
    const after = tokens[at + 2];
    const ones = after !== undefined ? NUMBER_WORDS[after] : undefined;
    return ones !== undefined && ones < 10
      ? { value: first * 10 + ones, size: 3 }
      : { value: first * 10, size: 2 };
  }
  return { value: first, size: 1 };
}

// --- Nhảy tới bước ---------------------------------------------------------------------------
const STEP_WORDS = new Set(['bước', 'buoc', 'step']);
const ORDINAL_FILLER = new Set(['số', 'thứ', 'so', 'thu', 'number']);
const FIRST_WORDS = new Set(['đầu', 'đầu tiên', 'dau', 'first']);
const LAST_WORDS = new Set(['cuối', 'cuối cùng', 'cuoi', 'last', 'final']);

function gotoCommand(text: string): VoiceCommand | null {
  const tokens = text.split(' ');
  const ascii = isAsciiText(text);
  for (let index = 0; index < tokens.length; index += 1) {
    if (!STEP_WORDS.has(tokens[index]!)) continue;
    let at = index + 1;
    if (ORDINAL_FILLER.has(tokens[at] ?? '')) at += 1;
    const word = tokens[at] ?? '';
    // Không dấu: "buoc sau" là "bước sau" (bước kế), không phải bước 6.
    if (ascii && word === 'sau') continue;
    if (FIRST_WORDS.has(word)) return { type: 'goto', step: 'first' };
    if (LAST_WORDS.has(word)) return { type: 'goto', step: 'last' };
    const number = readNumber(tokens, at);
    if (number && number.value >= 1 && number.value <= 60) {
      return { type: 'goto', step: number.value };
    }
  }
  return null;
}

// --- Khẩu phần -------------------------------------------------------------------------------
const PEOPLE_WORDS = new Set(['người', 'nguoi', 'suất', 'suat', 'people', 'servings', 'persons']);
const SERVING_CUES = [
  'nấu cho',
  'làm cho',
  'đổi',
  'chỉnh',
  'thành',
  'khẩu phần',
  'tăng',
  'giảm',
  'lên',
  'xuống',
  'cho',
  'for',
  'make it',
  'serves',
  'change',
];

function servingsCommand(text: string): VoiceCommand | null {
  const tokens = text.split(' ');
  if (!has(text, SERVING_CUES)) return null;
  for (let index = 1; index < tokens.length; index += 1) {
    if (!PEOPLE_WORDS.has(tokens[index]!)) continue;
    // "hai mươi người": thử số dài nhất kết thúc ngay trước "người".
    for (const size of [3, 2, 1]) {
      const start = index - size;
      if (start < 0) continue;
      const number = readNumber(tokens, start);
      if (number && number.size === size && number.value >= 1 && number.value <= 30) {
        return { type: 'servings', servings: number.value };
      }
    }
  }
  return null;
}

// --- Định lượng nguyên liệu ------------------------------------------------------------------
const AMOUNT_CUES = ['bao nhiêu', 'mấy', 'định lượng', 'lượng', 'how much', 'how many'];
const NOT_AMOUNT = ['calo', 'calories', 'calorie', 'tiền', 'giá', 'phút', 'lâu', 'người', 'bước'];

// Có dấu thì so có dấu ("cá" khác "cà"); câu gõ không dấu thì so bản bỏ dấu.
const itemKey = (item: string, ascii: boolean) => {
  const name = normalizeSpeech((item.split(':')[0] ?? '').replace(/\s*\(.*?\)\s*/g, ' '));
  return ascii ? foldVietnamese(name) : name;
};

/** "Bao nhiêu muối?", "nước mắm mấy muỗng": dòng nguyên liệu khớp tên, không khớp thì null. */
function amountCommand(text: string, ingredients: readonly string[]): VoiceCommand | null {
  if (!ingredients.length || !has(text, AMOUNT_CUES) || has(text, NOT_AMOUNT)) return null;
  if (has(text, SUBSTITUTE)) return null;
  const ascii = isAsciiText(text);
  const folded = ` ${text} `;
  let best: { item: string; size: number } | null = null;
  for (const item of ingredients) {
    const key = itemKey(item, ascii);
    if (key.length < 2) continue;
    if (folded.includes(` ${key} `) && (!best || key.length > best.size)) {
      best = { item, size: key.length };
    }
  }
  if (best) return { type: 'amount', item: best.item };
  // Nói tắt ("bao nhiêu cá" cho "Cá lóc"): chỉ nhận khi đúng một nguyên liệu bắt đầu như vậy.
  const words = folded.trim().split(' ');
  const matches = new Set<string>();
  for (const word of words) {
    if (word.length < 2) continue;
    for (const item of ingredients) {
      const key = itemKey(item, ascii);
      if (key === word || key.startsWith(`${word} `)) matches.add(item);
    }
  }
  return matches.size === 1 ? { type: 'amount', item: [...matches][0]! } : null;
}

// Rõ là muốn sang bước kế / nghe lại bước, kể cả khi nói dạng câu hỏi ("bước tiếp là gì?").
const NEXT_STRONG = [
  'bước tiếp',
  'bước tiếp theo',
  'bước kế',
  'bước kế tiếp',
  'bước sau',
  'qua bước',
  'sang bước',
  'làm gì tiếp',
  'tiếp theo làm gì',
  'next step',
  'what s next',
];
const REPEAT_STRONG = [
  'bước này là gì',
  'bước này làm gì',
  'đang làm gì',
  'đang ở bước nào',
  'tới bước nào rồi',
  'đến bước nào rồi',
  'đang làm tới đâu',
  'what s this step',
  'where was i',
  'where are we',
];

export type ParseContext = {
  /** Danh sách nguyên liệu của món đang nấu ("Muối: 1 muỗng cà phê") — để hiểu "bao nhiêu muối". */
  ingredients?: readonly string[];
};

export function parseVoiceCommand(
  input: string,
  now: Date = new Date(),
  context: ParseContext = {},
): VoiceCommand {
  const raw = cleanUtterance(input);
  const text = normalizeSpeech(raw);
  if (!text) return { type: 'unknown' };
  const words = text.split(' ');

  if (isStopSpeaking(text)) return { type: 'stopSpeaking' };
  const seconds = parseSpokenDuration(raw);
  const cancel = cancelCommand(text, seconds);
  if (cancel) return cancel;
  if (has(text, PHRASES.stopAlarm)) return { type: 'stopAlarm' };

  // "chuẩn bị", "thiết bị": chữ "bị" ở đây không phải dấu hiệu câu hỏi/thay thế.
  const plain = text.replace(/(^|\s)(chuẩn|thiết|trang|chuan|thiet) (bị|bi)(?=\s|$)/gu, '$1$2$3');
  const asksQuestion = raw.includes('?') || (words.length >= 3 && has(plain, QUESTION_CUES));
  // "thêm 5 phút cho nồi xương", "bớt 3 phút", "đổi thành 20 phút": chỉnh chuông đang chạy.
  const mode = seconds && !asksQuestion && !has(text, NEW_TIMER) ? adjustMode(text) : null;
  if (mode && seconds) {
    const target = timerTarget(raw);
    return target
      ? { type: 'adjustTimer', mode, seconds, target }
      : { type: 'adjustTimer', mode, seconds };
  }
  const timer = timerCommand(raw, text, now);
  if (timer) return timer;
  // "5 phút nữa": hoãn chuông đang kêu, hoặc chờ thêm.
  if (seconds && !asksQuestion && has(text, ['nữa', 'more', 'extra'])) {
    return { type: 'adjustTimer', mode: 'add', seconds };
  }
  if (has(text, PHRASES.timerStatus)) {
    const target = timerTarget(text);
    return target ? { type: 'timerStatus', target } : { type: 'timerStatus' };
  }
  if (has(text, PHRASES.exit)) return { type: 'exit' };
  if (has(text, PHRASES.pause)) return { type: 'pause' };
  const core = coreWordCount(raw);
  // "Bước 3 là gì" là đọc bước 3; "bước 3 nấu bao lâu" là câu hỏi.
  const readCue = has(text, ['là gì', 'làm gì', 'đọc', 'nói', 'xem', 'mở']);
  if (core <= 6 && !has(text, STRONG_DONE) && (!asksQuestion || readCue)) {
    const jump = gotoCommand(text);
    if (jump) return jump;
  }
  const servings = !asksQuestion && core <= 9 ? servingsCommand(text) : null;
  if (servings) return servings;
  if (core <= 10) {
    const amount = amountCommand(plain, context.ingredients ?? []);
    if (amount) return amount;
  }
  if (has(text, PHRASES.back)) return { type: 'back' };
  if (core <= 6 && has(text, REPEAT_STRONG)) return { type: 'repeat' };
  if (core <= 6 && has(text, NEXT_STRONG) && !has(text, ['có', 'không', 'nên', 'bao lâu'])) {
    return { type: 'done' };
  }

  if (has(text, PHRASES.notDone) || (words.length <= 2 && BARE_NOT_DONE.has(words[0]!))) {
    return { type: 'notDone' };
  }
  if (!asksQuestion && core <= 10 && has(text, PHRASES.repeat)) return { type: 'repeat' };
  if (core <= 10 && has(text, PHRASES.ingredients) && !has(plain, SUBSTITUTE)) {
    return { type: 'ingredients' };
  }
  if (!asksQuestion && core <= 6 && has(text, PHRASES.done)) return { type: 'done' };
  // Câu dài, tự nhiên nhưng rõ là đã xong ("mình làm xong cái bước này rồi đó").
  if (!asksQuestion && words.length <= 14 && has(text, STRONG_DONE)) return { type: 'done' };
  if (asksQuestion || words.length >= 3) return { type: 'question', text: input.trim() };
  return { type: 'unknown' };
}

// --- Nhiều ý trong một câu ("hẹn 10 phút rồi qua bước tiếp") --------------------------------
const CLAUSE_BREAKS = new Set(['và', 'va', 'rồi', 'roi', 'xong', 'then', 'and']);
const CLAUSE_PHRASES = ['sau đó', 'sau do', 'rồi thì', 'xong thì', 'với lại', 'and then'];
// "xong rồi", "được rồi": "rồi" thuộc vế trước, ngắt câu ngay sau nó.
const DONE_WORDS = new Set(['xong', 'được', 'đủ', 'ok', 'chín', 'sôi', 'mềm', 'ổn', 'duoc']);
const NAVIGATION = new Set<VoiceCommand['type']>(['done', 'back', 'goto', 'repeat', 'notDone']);
const COMBINABLE = new Set<VoiceCommand['type']>([
  'timer',
  'timers',
  'adjustTimer',
  'cancelTimer',
  'stopAlarm',
  'timerStatus',
  'ingredients',
  'amount',
  'servings',
  ...NAVIGATION,
]);

function splitClauses(text: string) {
  let value = ` ${text.replace(/[,;]/g, ' , ').replace(/\s+/g, ' ')} `;
  for (const phrase of CLAUSE_PHRASES) value = value.replaceAll(` ${phrase} `, ' , ');
  const tokens = value.split(' ').filter(Boolean);
  const clauses: string[][] = [[]];
  tokens.forEach((token, index) => {
    const current = clauses.at(-1)!;
    const last = index === tokens.length - 1;
    if (token === ',') {
      if (current.length) clauses.push([]);
      return;
    }
    if ((token === 'rồi' || token === 'roi') && DONE_WORDS.has(current.at(-1) ?? '')) {
      current.push(token);
      if (!last) clauses.push([]);
      return;
    }
    if ((token === 'xong' && current.length === 0) || !CLAUSE_BREAKS.has(token) || last) {
      current.push(token);
      return;
    }
    if (current.length) clauses.push([]);
  });
  return clauses.map((clause) => clause.join(' ')).filter(Boolean);
}

/**
 * Hiểu cả câu thành một hoặc nhiều lệnh theo thứ tự cần làm: "hẹn 10 phút rồi qua bước tiếp" →
 * [hẹn giờ, sang bước]. Chỉ tách khi MỌI vế đều là lệnh rõ ràng; có vế là câu hỏi thì giữ cả câu.
 * Việc đổi bước (sang/lùi/nhảy bước) luôn làm sau cùng và chỉ một lần.
 */
export function parseVoiceCommands(
  input: string,
  now: Date = new Date(),
  context: ParseContext = {},
): VoiceCommand[] {
  const whole = parseVoiceCommand(input, now, context);
  if (whole.type === 'timers' || whole.type === 'stopSpeaking') return [whole];
  const clauses = splitClauses(cleanUtterance(input).replace(/[.!?…]+/g, ' '));
  if (clauses.length < 2) return [whole];
  const parts = clauses.map((clause) => parseVoiceCommand(clause, now, context));
  if (parts.some((part) => !COMBINABLE.has(part.type))) return [whole];
  const unique = parts.filter(
    (part, index) => !parts.slice(0, index).some((other) => sameCommand(other, part)),
  );
  const moves = unique.filter((part) => NAVIGATION.has(part.type));
  if (moves.length > 1) return [whole];
  const ordered = [...unique.filter((part) => !NAVIGATION.has(part.type)), ...moves];
  return ordered.length ? ordered : [whole];
}

function sameCommand(a: VoiceCommand, b: VoiceCommand) {
  return JSON.stringify(a) === JSON.stringify(b);
}
