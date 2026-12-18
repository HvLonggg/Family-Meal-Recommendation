import type { Language } from '@/features/auth/types';
import type { CookStep } from '@/features/cooking/cookSession';
import { spokenDuration } from '@/features/cooking/durations';

/**
 * Lời của "người phụ bếp" đứng cạnh: đọc bước, chờ, nhắc giờ.
 * Mỗi lời có vài cách nói, chọn ngẫu nhiên và không lặp lại đúng cách vừa nói (đỡ giống máy).
 * Giọng đọc (features/voice) tự chuẩn hóa số, đơn vị ("200g", "1,5 kg") nên ở đây giữ chữ gốc.
 */
export const CLOSING: Record<Language, string> = {
  vi: 'Xong hay vướng chỗ nào thì cứ nói với mình nhé.',
  en: "When you're done or stuck, just tell me.",
};

// ------------------------------------------------------------------ chọn cách nói
let random: () => number = Math.random;
const lastPick = new Map<string, number>();
let timerHintSaid = false;

/** Test: cố định bộ chọn ngẫu nhiên. Gọi không tham số để trả lại Math.random và xóa lịch sử. */
export function setVoiceRandom(next?: () => number) {
  random = next ?? Math.random;
  resetVoiceVariety();
}

/** Bắt đầu phiên nấu mới: quên các cách nói đã dùng và gợi ý một-lần. */
export function resetVoiceVariety() {
  lastPick.clear();
  timerHintSaid = false;
}

/** Chọn một cách nói cho `key`, tránh lặp lại đúng cách vừa nói lần trước. */
export function vary(key: string, options: readonly string[]): string {
  if (options.length <= 1) return options[0] ?? '';
  let index = Math.min(options.length - 1, Math.floor(random() * options.length));
  if (index === lastPick.get(key)) index = (index + 1) % options.length;
  lastPick.set(key, index);
  return options[index]!;
}

// Công đoạn chờ thụ động: có thể làm việc khác trong lúc chờ.
const PASSIVE =
  /hầm|ninh|ướp|ngâm|ủ|luộc|kho|hấp|nướng|simmer|marinate|soak|braise|stew|bake|steam/;
// Đọc hết danh sách nguyên liệu khi ngắn; dài thì nói số lượng (đã hiện trên màn hình).
const READ_ALL_ITEMS = 6;

type StepContext = { dishName: string; servings: number; dishNumber: number; dishCount: number };

function end(text: string) {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

const join = (parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

/** Tên nguyên liệu (bỏ định lượng "Cá lóc: 300 g" → "Cá lóc") để đọc gọn. */
const itemName = (item: string) => item.split(':')[0]!.trim();

function timerHint(step: CookStep, language: Language) {
  if (!step.timerSeconds) return '';
  const vi = language === 'vi';
  const duration = spokenDuration(step.timerSeconds, language);
  const hint = vary(
    `timerHint-${language}`,
    vi
      ? [
          `Bước này mất khoảng ${duration}, cần canh giờ thì nói "hẹn giờ" nhé.`,
          `Chừng ${duration} thôi. Muốn mình canh thì bảo "hẹn giờ".`,
          `Khoảng ${duration}. Nói "hẹn giờ" là mình canh cho bạn.`,
        ]
      : [
          `This takes about ${duration}. Say "set a timer" and I'll watch it.`,
          `About ${duration}. Want me to keep time? Just say "set a timer".`,
          `Roughly ${duration} — say "set a timer" if you'd like a reminder.`,
        ],
  );
  // Bước chờ lâu (hầm, ninh, ướp…): gợi ý tranh thủ làm bước kế tiếp trong lúc chờ.
  const passive = step.timerSeconds >= 600 && PASSIVE.test(step.text.toLowerCase());
  const meanwhile = passive
    ? vary(
        `meanwhile-${language}`,
        vi
          ? [
              'Trong lúc chờ, bạn cứ làm bước sau, chuông kêu mình gọi.',
              'Lúc chờ thì tranh thủ bước tiếp theo nhé, tới giờ mình nhắc.',
            ]
          : [
              "While it cooks, feel free to move on — I'll call you when it's time.",
              "You can start the next step meanwhile; I'll ring when it's ready.",
            ],
      )
    : '';
  return join([hint, meanwhile]);
}

function stepOpener(step: CookStep, language: Language) {
  const vi = language === 'vi';
  const number = step.dishStep ?? step.number;
  const total = step.dishSteps ?? step.groupSize;
  const group = step.kind === 'preparation' ? (vi ? 'Sơ chế' : 'Prep') : vi ? 'Nấu' : 'Cooking';
  if (number === 1) {
    // Bước đầu của món: nói rõ tổng số bước một lần.
    return vary(
      `opener-first-${language}`,
      vi
        ? [`${group}, bước 1 trên ${total}.`, `Bắt đầu nhé. ${group}, bước 1 trên ${total}.`]
        : [`${group}, step 1 of ${total}.`, `Here we go. ${group}, step 1 of ${total}.`],
    );
  }
  if (number === total) {
    return vary(
      `opener-last-${language}`,
      vi
        ? [`Bước cuối rồi, bước ${number}.`, `Bước ${number}, cũng là bước cuối nè.`]
        : [`Last step, step ${number}.`, `Step ${number} — the final one.`],
    );
  }
  if (step.kind === 'cooking' && step.number === 1) {
    return vary(
      `opener-cook-${language}`,
      vi
        ? [
            `Giờ mình vào phần nấu. Bước ${number}.`,
            `Sơ chế xong rồi, sang nấu nhé. Bước ${number}.`,
          ]
        : [`Now for the cooking. Step ${number}.`, `Prep's done — time to cook. Step ${number}.`],
    );
  }
  return vary(
    `opener-${language}`,
    vi
      ? [
          `Bước ${number}.`,
          `Tiếp theo, bước ${number}.`,
          `Sang bước ${number} nhé.`,
          `Bước ${number} nè.`,
        ]
      : [
          `Step ${number}.`,
          `Next up, step ${number}.`,
          `On to step ${number}.`,
          `Step ${number}, here we go.`,
        ],
  );
}

export type StepLines = {
  /** Lời đọc đầy đủ. */
  speech: string;
  /** Lời dẫn ngắn hiện trên màn hình (nội dung bước đã hiện bằng chữ to nên không chép lại). */
  cue: string;
};

/** Lời đọc và lời dẫn của một bước. `repeat`: đọc lại bước đang làm ("đọc lại"). */
export function stepLines(
  step: CookStep,
  context: StepContext,
  language: Language,
  { repeat = false }: { repeat?: boolean } = {},
): StepLines {
  const vi = language === 'vi';
  if (step.kind === 'ingredients') {
    const items = step.items ?? [];
    const intro =
      context.dishCount > 1
        ? vi
          ? `Món thứ ${context.dishNumber} trên ${context.dishCount}: ${context.dishName}, cho ${context.servings} người.`
          : `Dish ${context.dishNumber} of ${context.dishCount}: ${context.dishName}, for ${context.servings}.`
        : vary(
            `intro-${language}`,
            vi
              ? [
                  `Mình cùng nấu ${context.dishName} cho ${context.servings} người nhé.`,
                  `Hôm nay mình nấu ${context.dishName}, cho ${context.servings} người.`,
                  `Vào bếp thôi! Món ${context.dishName}, cho ${context.servings} người.`,
                ]
              : [
                  `Let's cook ${context.dishName} for ${context.servings}.`,
                  `Today we're making ${context.dishName}, for ${context.servings}.`,
                  `Into the kitchen! ${context.dishName}, for ${context.servings}.`,
                ],
          );
    const list = !items.length
      ? vi
        ? 'Món này chưa có danh sách nguyên liệu, mình bắt đầu luôn nhé.'
        : "There's no ingredient list yet, so let's just start."
      : items.length <= READ_ALL_ITEMS
        ? vi
          ? `Bạn chuẩn bị: ${items.map(itemName).join(', ')}.`
          : `Get these ready: ${items.map(itemName).join(', ')}.`
        : vi
          ? `Có ${items.length} nguyên liệu trên màn hình, bạn soạn đủ nhé. Cần mình đọc thì nói "nguyên liệu".`
          : `There are ${items.length} ingredients on screen. Say "ingredients" if you want me to read them.`;
    const lead = repeat ? (vi ? 'Nhắc lại nè.' : 'Once more.') : '';
    return { speech: join([lead, intro, list, CLOSING[language]]), cue: CLOSING[language] };
  }
  if (step.kind === 'finish') {
    const head = vary(
      `finish-${language}`,
      vi
        ? [`Sắp xong ${context.dishName} rồi!`, `Bước cuối của ${context.dishName} nè.`]
        : [`Almost done with ${context.dishName}!`, `Final touch for ${context.dishName}.`],
    );
    const tail = vary(
      `finish-tail-${language}`,
      vi
        ? ['Ưng rồi thì nói "xong rồi" để mình ghi lại nhé.', 'Nếu đã ổn, bạn nói "xong rồi" nha.']
        : ['Happy with it? Say "done" and I\'ll log it.', 'If it looks right, just say "done".'],
    );
    return { speech: join([head, step.text && end(step.text), tail]), cue: tail };
  }
  const lead = repeat
    ? vary(
        `repeat-${language}`,
        vi
          ? ['Mình đọc lại nhé.', 'Nhắc lại bước này nè.', 'Bước này là:']
          : ['Here it is again.', 'Once more.', 'This step:'],
      )
    : stepOpener(step, language);
  const hint = timerHint(step, language);
  return { speech: join([lead, end(step.text), hint]), cue: hint };
}

export function stepSpeech(step: CookStep, context: StepContext, language: Language) {
  return stepLines(step, context, language).speech;
}

export function stepCue(step: CookStep, language: Language) {
  return stepLines(step, { dishName: '', servings: 0, dishNumber: 1, dishCount: 1 }, language).cue;
}

/** Gợi ý giữ ứng dụng mở/khóa máy: chỉ nói một lần mỗi phiên (lần hẹn giờ đầu tiên). */
function backgroundHint(background: boolean, language: Language) {
  if (timerHintSaid) return '';
  timerHintSaid = true;
  if (language === 'vi') {
    return background ? 'Khóa màn hình chuông vẫn kêu nhé.' : 'Bạn nhớ để ứng dụng mở nhé.';
  }
  return background
    ? "It'll ring even with the screen locked."
    : 'Keep the app open so it can ring.';
}

/** Một dòng nguyên liệu đọc thành câu ngắn có quãng nghỉ: "Cá lóc: 500 g" → "Cá lóc, 500 g." */
function itemSentence(item: string) {
  const [name = '', ...rest] = item.split(':');
  const quantity = rest.join(':').trim();
  return end(quantity ? `${name.trim()}, ${quantity}` : name.trim());
}

const vi = {
  /** Lời dẫn ngắn trước bước kế tiếp (có thể rỗng để không lần nào cũng nói). */
  next: () => vary('next-vi', ['Dạ.', 'Tốt lắm.', 'Ok nè.', 'Ngon.', '']),
  /** Đáp ngắn như phụ bếp khi nhận việc ("Dạ.", "Được nè."). */
  ack: () => vary('ack-vi', ['Dạ.', 'Được nè.', 'Ok bạn.']),
  /** Tên chuông đọc ra khi chuông tự đặt theo bước (nhãn đầy đủ chỉ hiện trên màn hình). */
  thisStep: () => 'bước này',
  noSuchStep: (total: number) =>
    vary('noSuchStep-vi', [
      `Món này chỉ có ${total} bước thôi bạn.`,
      `Ủa, món này có ${total} bước à. Bạn chọn bước khác nhé.`,
    ]),
  amount: (name: string, quantity: string) =>
    quantity
      ? vary('amount-vi', [
          `Dạ, ${name} cần ${quantity} nhé.`,
          `${name} thì ${quantity} bạn nha.`,
          `Bạn dùng ${name} ${quantity} nhé.`,
        ])
      : `${name} thì bạn nêm theo khẩu vị nhé.`,
  servingsChanged: (count: number) =>
    vary('servings-vi', [
      `Dạ, mình đổi sang ${count} người rồi nhé. Định lượng trên màn hình đã tính lại.`,
      `Ok, giờ mình nấu cho ${count} người. Nguyên liệu đã đổi theo rồi nha.`,
    ]),
  servingsSame: (count: number) => `Mình đang tính cho ${count} người rồi nè.`,
  /** Nhắc ngắn ở bước nguyên liệu khi người dùng chưa xong (không đọc lại cả danh sách dài). */
  prepReminder: (items: string[]) =>
    items.length && items.length <= READ_ALL_ITEMS
      ? `Bạn soạn ${items.map(itemName).join(', ')} nhé.`
      : 'Bạn cứ soạn đủ nguyên liệu trên màn hình nhé.',
  waiting: (step: string) =>
    join([
      vary('waiting-vi', [
        `Không sao, cứ từ từ. Mình nhắc lại: ${end(step)}`,
        `Không vội đâu. Bước này là: ${end(step)}`,
        `Được, mình chờ. Nhắc lại nè: ${end(step)}`,
      ]),
      vary('waiting-tail-vi', [
        'Xong thì gọi mình nhé.',
        'Mình ở đây chờ bạn.',
        'Xong rồi bảo mình nha.',
      ]),
    ]),
  waitingCue: () =>
    vary('waitingCue-vi', [
      'Không sao, mình chờ bạn.',
      'Cứ từ từ, mình ở đây.',
      'Không vội, xong thì gọi mình.',
    ]),
  unknown: () =>
    vary('unknown-vi', [
      'Mình chưa nghe rõ. Bạn nói lại giúp mình nhé?',
      'Xin lỗi, mình chưa hiểu. Bạn có thể nói "xong rồi", "đọc lại" hoặc "hẹn giờ 10 phút".',
      'Bạn nói lại được không? Mình nghe chưa rõ lắm.',
    ]),
  askDuration: () =>
    vary('askDuration-vi', [
      'Hẹn bao lâu đây bạn?',
      'Bạn muốn mình canh bao nhiêu phút?',
      'Cho mình biết thời gian nhé, ví dụ "10 phút".',
    ]),
  timerSet: (duration: string, label: string, background: boolean) =>
    join([
      vary('timerSet-vi', [
        `Dạ, mình hẹn ${duration} cho ${label} nhé.`,
        `Ok, mình canh ${duration} cho ${label}.`,
        `Được rồi, ${duration} cho ${label}, tới giờ mình gọi.`,
      ]),
      backgroundHint(background, 'vi'),
    ]),
  noTimers: () =>
    vary('noTimers-vi', ['Hiện chưa có chuông nào chạy.', 'Chưa có chuông nào đang chạy cả.']),
  remaining: (label: string, duration: string) => `${label}: còn ${duration}.`,
  ring: (label: string) =>
    join([
      vary('ring-vi', [
        `Reng reng! Hết giờ ${label} rồi.`,
        `Tới giờ ${label} rồi nè!`,
        `Hết giờ ${label} rồi bạn ơi!`,
      ]),
      vary('ring-tail-vi', [
        'Xong chưa, hay mình hẹn thêm 5 phút?',
        'Bạn xem thử nhé: "xong rồi" hoặc "thêm 5 phút".',
        'Ổn chưa bạn? Chưa thì mình canh thêm 5 phút.',
      ]),
    ]),
  alarmDone: (label: string) =>
    vary('alarmDone-vi', [
      `Đã tắt chuông ${label}.`,
      `Ok, tắt chuông ${label} rồi.`,
      `Tắt chuông ${label} rồi nhé.`,
    ]),
  snoozed: (label: string, duration: string) =>
    vary('snoozed-vi', [
      `Được, thêm ${duration} cho ${label}.`,
      `Ok, mình canh thêm ${duration} cho ${label}.`,
      `Thêm ${duration} cho ${label} nhé, tới giờ mình gọi.`,
    ]),
  back: () =>
    vary('back-vi', ['Quay lại bước trước nhé.', 'Ok, lùi lại một bước.', 'Mình quay lại nhé.']),
  first: () => vary('first-vi', ['Đây là bước đầu rồi.', 'Mình đang ở bước đầu tiên mà.']),
  paused: () =>
    vary('paused-vi', [
      'Mình tạm nghỉ nghe nhé. Cần thì bấm "Trò chuyện".',
      'Ok, mình im lặng đây. Cần mình cứ bấm "Trò chuyện".',
    ]),
  logged: (name: string) =>
    vary('logged-vi', [
      `Tuyệt! Đã ghi ${name} vào lịch sử món đã nấu.`,
      `Ngon lành! ${name} đã vào lịch sử nấu của bạn.`,
      `Xong ${name} rồi, mình ghi lại nhé.`,
    ]),
  finished: (count: number, duration: string) =>
    count > 1
      ? vary('finished-many-vi', [
          `Xong cả ${count} món trong ${duration}. Mời cả nhà vào mâm!`,
          `Hoàn thành ${count} món trong ${duration}. Chúc cả nhà ngon miệng!`,
        ])
      : vary('finished-vi', [
          `Xong rồi, mất ${duration}. Chúc cả nhà ăn ngon!`,
          `Hoàn thành trong ${duration}. Mời cả nhà vào mâm!`,
        ]),
  answerFailed: () =>
    vary('answerFailed-vi', [
      'Mình chưa trả lời được câu này, bạn hỏi lại ngắn hơn nhé.',
      'Mạng hơi chập chờn, bạn hỏi lại giúp mình nha.',
    ]),
  ingredients: (items: string[]) =>
    items.length
      ? `${vary('ingredients-vi', ['Dạ, nguyên liệu gồm:', 'Bạn cần nè.', 'Món này cần:'])} ${items.map(itemSentence).join(' ')}`
      : 'Món này chưa có danh sách nguyên liệu, mình bắt đầu luôn nhé.',
  checkIn: () =>
    vary('checkIn-vi', [
      'Bạn làm tới đâu rồi? Cần gì cứ gọi mình nhé.',
      'Ổn không bạn? Xong thì nói "xong rồi" nha.',
      'Mình vẫn ở đây nè, vướng gì cứ hỏi.',
    ]),
  noRinging: () =>
    vary('noRinging-vi', ['Không có chuông nào đang kêu.', 'Chuông đâu có kêu đâu bạn.']),
  adjusted: (mode: 'add' | 'subtract' | 'set', label: string, amount: string, left: string) =>
    mode === 'set'
      ? vary('adjusted-set-vi', [`Đã đổi ${label} thành ${left}.`, `Ok, ${label} còn ${left}.`])
      : vary(`adjusted-${mode}-vi`, [
          `Đã ${mode === 'add' ? 'thêm' : 'bớt'} ${amount} cho ${label}, còn ${left}.`,
          `Ok, ${mode === 'add' ? 'thêm' : 'bớt'} ${amount} cho ${label}, còn ${left}.`,
        ]),
  cantShorten: (label: string, left: string) =>
    `${label} chỉ còn ${left}, mình không bớt thêm được. Muốn hủy thì nói "hủy chuông" nhé.`,
  cancelled: (label: string) =>
    vary('cancelled-vi', [`Đã hủy chuông ${label}.`, `Ok, bỏ chuông ${label} rồi.`]),
  cancelledAll: (count: number) =>
    vary('cancelledAll-vi', [`Đã hủy cả ${count} chuông.`, `Ok, tắt hết ${count} chuông rồi.`]),
  whichTimer: (labels: string) => `Bạn muốn mình làm với chuông nào: ${labels}?`,
  timerMissing: (target: string, labels: string) =>
    `Mình không thấy chuông nào tên ${target}. Đang có: ${labels}.`,
  timersSet: (items: string[]) =>
    vary('timersSet-vi', [`Đã hẹn ${items.join(' và ')}.`, `Ok, mình canh ${items.join(' và ')}.`]),
  timerItem: (duration: string, label: string) => `${duration} cho ${label}`,
  clockLabel: (time: string) => `Hẹn lúc ${time}`,
  timerAt: (time: string, left: string, tomorrow: boolean) =>
    tomorrow
      ? `Giờ đó hôm nay qua rồi, mình hẹn ${time} ngày mai, còn ${left} nữa.`
      : `Đã hẹn lúc ${time}, còn ${left} nữa.`,
};

const en: typeof vi = {
  next: () => vary('next-en', ['Okay.', 'Nice.', 'Great.', 'Alright.', '']),
  ack: () => vary('ack-en', ['Sure.', 'Okay.', 'Got it.']),
  thisStep: () => 'this step',
  noSuchStep: (total: number) => `This dish only has ${total} steps.`,
  amount: (name: string, quantity: string) =>
    quantity ? `${name}: ${quantity}.` : `${name}: season to taste.`,
  servingsChanged: (count: number) =>
    `Okay, now cooking for ${count}. The amounts on screen are updated.`,
  servingsSame: (count: number) => `We're already cooking for ${count}.`,
  prepReminder: (items: string[]) =>
    items.length && items.length <= READ_ALL_ITEMS
      ? `Get ${items.map(itemName).join(', ')} ready.`
      : 'Get everything on the screen ready.',
  waiting: (step: string) =>
    join([
      vary('waiting-en', [
        `No rush. Here it is again: ${end(step)}`,
        `Take your time. This step: ${end(step)}`,
        `Sure, I'll wait. Once more: ${end(step)}`,
      ]),
      vary('waiting-tail-en', [
        "Call me when you're ready.",
        "I'm right here.",
        'Just say "done" when it is.',
      ]),
    ]),
  waitingCue: () =>
    vary('waitingCue-en', [
      "No rush, I'll wait.",
      "Take your time, I'm here.",
      'Call me when you are ready.',
    ]),
  unknown: () =>
    vary('unknown-en', [
      "Sorry, I didn't catch that. Could you say it again?",
      'I didn\'t quite get that. Try "done", "repeat" or "set a timer for 10 minutes".',
      "Say that once more? I didn't hear it clearly.",
    ]),
  askDuration: () =>
    vary('askDuration-en', [
      'How long should I set it for?',
      'How many minutes would you like?',
      'Tell me how long, like "10 minutes".',
    ]),
  timerSet: (duration: string, label: string, background: boolean) =>
    join([
      vary('timerSet-en', [
        `Timer set: ${duration} for ${label}.`,
        `Okay, ${duration} for ${label}. I'll keep an eye on it.`,
        `Got it, ${duration} for ${label}. I'll call you.`,
      ]),
      backgroundHint(background, 'en'),
    ]),
  noTimers: () =>
    vary('noTimers-en', ['There are no timers running.', 'No timers are running right now.']),
  remaining: (label: string, duration: string) => `${label}: ${duration} left.`,
  ring: (label: string) =>
    join([
      vary('ring-en', [
        `Ding ding! Time's up for ${label}.`,
        `${label} is ready!`,
        `Hey, time for ${label}!`,
      ]),
      vary('ring-tail-en', [
        'Is it done, or shall I add 5 minutes?',
        'Take a look: say "done" or "5 more minutes".',
        'All good? If not, I can add 5 minutes.',
      ]),
    ]),
  alarmDone: (label: string) =>
    vary('alarmDone-en', [
      `Alarm for ${label} stopped.`,
      `Okay, ${label} alarm is off.`,
      `${label} alarm off.`,
    ]),
  snoozed: (label: string, duration: string) =>
    vary('snoozed-en', [
      `Okay, ${duration} more for ${label}.`,
      `Sure, another ${duration} for ${label}.`,
      `${duration} more for ${label}. I'll call you.`,
    ]),
  back: () => vary('back-en', ['Going back one step.', 'Okay, one step back.', 'Back we go.']),
  first: () =>
    vary('first-en', ['This is already the first step.', "We're at the very first step."]),
  paused: () =>
    vary('paused-en', [
      'I\'ll stop listening for now. Tap "Talk" when you need me.',
      'Okay, going quiet. Tap "Talk" anytime.',
    ]),
  logged: (name: string) =>
    vary('logged-en', [
      `Great job! ${name} is in your cooking history.`,
      `Nicely done! I've logged ${name}.`,
      `${name} done — logged it for you.`,
    ]),
  finished: (count: number, duration: string) =>
    vary('finished-en', [
      `You cooked ${count} ${count === 1 ? 'dish' : 'dishes'} in ${duration}. Enjoy your meal!`,
      `All done in ${duration}. Time to eat!`,
    ]),
  answerFailed: () =>
    vary('answerFailed-en', [
      "I couldn't answer that one — try a shorter question.",
      'The connection is a bit shaky, could you ask again?',
    ]),
  ingredients: (items: string[]) =>
    items.length
      ? `${vary('ingredients-en', ["You'll need:", 'Ingredients:', 'Get these:'])} ${items.map(itemSentence).join(' ')}`
      : "There's no ingredient list for this dish yet, so let's get started.",
  checkIn: () =>
    vary('checkIn-en', [
      "How's it going? Call me if you need anything.",
      'All good? Say "done" when you\'re ready.',
      "I'm still here if you get stuck.",
    ]),
  noRinging: () =>
    vary('noRinging-en', ['No alarm is ringing right now.', "Nothing's ringing at the moment."]),
  adjusted: (mode: 'add' | 'subtract' | 'set', label: string, amount: string, left: string) =>
    mode === 'set'
      ? vary('adjusted-set-en', [`${label} is now set to ${left}.`, `Okay, ${label}: ${left}.`])
      : vary(`adjusted-${mode}-en`, [
          `${mode === 'add' ? 'Added' : 'Took off'} ${amount} ${mode === 'add' ? 'to' : 'from'} ${label}, ${left} left.`,
          `Okay, ${mode === 'add' ? 'added' : 'took off'} ${amount} — ${label} has ${left} left.`,
        ]),
  cantShorten: (label: string, left: string) =>
    `${label} only has ${left} left, so I can't take off that much. Say "cancel the timer" to remove it.`,
  cancelled: (label: string) =>
    vary('cancelled-en', [`Timer ${label} cancelled.`, `Okay, dropped the ${label} timer.`]),
  cancelledAll: (count: number) =>
    vary('cancelledAll-en', [
      `Cancelled all ${count} timers.`,
      `Okay, all ${count} timers are off.`,
    ]),
  whichTimer: (labels: string) => `Which timer do you mean: ${labels}?`,
  timerMissing: (target: string, labels: string) =>
    `I can't find a timer called ${target}. Running now: ${labels}.`,
  timersSet: (items: string[]) =>
    vary('timersSet-en', [
      `Timers set: ${items.join(' and ')}.`,
      `Okay, watching ${items.join(' and ')}.`,
    ]),
  timerItem: (duration: string, label: string) => `${duration} for ${label}`,
  clockLabel: (time: string) => `Reminder at ${time}`,
  timerAt: (time: string, left: string, tomorrow: boolean) =>
    tomorrow
      ? `That time has passed today, so I set it for ${time} tomorrow, ${left} from now.`
      : `Set for ${time}, ${left} from now.`,
};

export const voiceLines: Record<Language, typeof vi> = { vi, en };
