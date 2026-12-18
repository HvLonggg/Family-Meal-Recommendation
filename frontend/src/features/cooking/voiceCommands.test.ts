import { describe, expect, it } from 'vitest';

import {
  cleanUtterance,
  coreWordCount,
  parseVoiceCommand,
  parseVoiceCommands,
  type VoiceCommand,
} from '@/features/cooking/voiceCommands';

// 18:00 trên máy người dùng: "lúc 7 giờ tối" là 1 tiếng nữa.
const EVENING = new Date(2026, 9, 23, 18, 0, 0);
const INGREDIENTS = [
  'Cá lóc: 500 g',
  'Me chua: 40 g',
  'Nước mắm: 2 muỗng canh',
  'Muối: 1 muỗng cà phê',
  'Đường: 1 muỗng canh',
  'Cà chua: 2 quả',
  'Hành lá: 3 cây',
];

type Expected = Partial<VoiceCommand> | Partial<VoiceCommand>[];

/**
 * Bộ câu nói thật khi đang nấu (giọng miền, không dấu, lỗi nhận dạng, số đọc bằng chữ, nhiều ý
 * trong một câu) → lệnh phụ bếp phải làm. Mỗi dòng: [câu nói, lệnh mong đợi].
 */
const CORPUS: [string, Expected][] = [
  // Sang bước kế.
  ['xong rồi', { type: 'done' }],
  ['song rồi', { type: 'done' }],
  ['xong dồi', { type: 'done' }],
  ['ok tiếp đi', { type: 'done' }],
  ['Rồng ơi, xong rồi nhé', { type: 'done' }],
  ['ờ xong rồi', { type: 'done' }],
  ['bước tiếp theo', { type: 'done' }],
  ['qua bước tiếp', { type: 'done' }],
  ['bước tiếp theo là gì', { type: 'done' }],
  ['làm gì tiếp đây', { type: 'done' }],
  ['típ đi', { type: 'done' }],
  ['ô kê', { type: 'done' }],
  ['tiếp tục', { type: 'done' }],
  ['xong rui', { type: 'done' }],
  ['mình làm xong rồi đó', { type: 'done' }],
  ['next step', { type: 'done' }],
  // Lùi bước.
  ['quay lại', { type: 'back' }],
  ['lùi lại một bước', { type: 'back' }],
  ['bước trước', { type: 'back' }],
  ['quay lai buoc truoc', { type: 'back' }],
  // Đọc lại.
  ['đọc lại', { type: 'repeat' }],
  ['độc lại đi', { type: 'repeat' }],
  ['nói lại giùm mình', { type: 'repeat' }],
  ['bước này là gì', { type: 'repeat' }],
  ['mình đang ở bước nào', { type: 'repeat' }],
  ['chưa nghe rõ', { type: 'repeat' }],
  ['đọc tiếp đi', { type: 'repeat' }],
  ['gì cơ', { type: 'repeat' }],
  // Nhảy tới bước.
  ['bước 3', { type: 'goto', step: 3 }],
  ['qua bước ba', { type: 'goto', step: 3 }],
  ['chuyển sang bước số 5 giúp mình', { type: 'goto', step: 5 }],
  ['nhảy tới bước mười hai', { type: 'goto', step: 12 }],
  ['quay lại bước 2', { type: 'goto', step: 2 }],
  ['về bước đầu tiên', { type: 'goto', step: 'first' }],
  ['bước cuối cùng', { type: 'goto', step: 'last' }],
  ['go to step four', { type: 'goto', step: 4 }],
  ['buoc hai', { type: 'goto', step: 2 }],
  ['bước 3 là gì', { type: 'goto', step: 3 }],
  // Nguyên liệu, định lượng.
  ['nguyên liệu', { type: 'ingredients' }],
  ['cần chuẩn bị những gì', { type: 'ingredients' }],
  ['đọc nguyên liệu cho mình nghe', { type: 'ingredients' }],
  ['what do i need', { type: 'ingredients' }],
  ['bao nhiêu muối', { type: 'amount', item: 'Muối: 1 muỗng cà phê' }],
  ['nước mắm mấy muỗng', { type: 'amount', item: 'Nước mắm: 2 muỗng canh' }],
  ['cần bao nhiêu cá', { type: 'amount', item: 'Cá lóc: 500 g' }],
  ['me chua bao nhiêu gam vậy', { type: 'amount', item: 'Me chua: 40 g' }],
  ['bao nhieu duong', { type: 'amount', item: 'Đường: 1 muỗng canh' }],
  // Hẹn giờ.
  ['hẹn giờ 10 phút', { type: 'timer', seconds: 600 }],
  ['hẹn năm phút', { type: 'timer', seconds: 300 }],
  ['hẹn giờ mười lăm phút', { type: 'timer', seconds: 900 }],
  ['nhắc mình sau một tiếng rưỡi', { type: 'timer', seconds: 5400 }],
  ['hẹn dờ 10 phúc', { type: 'timer', seconds: 600 }],
  ['rồng ơi canh giùm 20 phút hầm xương nha', { type: 'timer', seconds: 1200, label: 'Hầm xương' }],
  ['hai mươi phút nữa gọi mình', { type: 'timer', seconds: 1200 }],
  ['đặt chuông ba phút rưỡi', { type: 'timer', seconds: 210 }],
  [
    'hẹn 10 phút luộc trứng và 25 phút hầm xương',
    {
      type: 'timers',
      timers: [
        { seconds: 600, label: 'Luộc trứng' },
        { seconds: 1500, label: 'Hầm xương' },
      ],
    },
  ],
  ['báo mình lúc 7 giờ tối', { type: 'timer', seconds: 3600 }],
  ['hẹn giờ', { type: 'timer', seconds: null }],
  ['15 phút', { type: 'timer', seconds: 900 }],
  // Chỉnh, hủy, hỏi chuông.
  ['thêm 5 phút', { type: 'adjustTimer', mode: 'add', seconds: 300 }],
  ['bớt hai phút', { type: 'adjustTimer', mode: 'subtract', seconds: 120 }],
  ['đổi thành 20 phút', { type: 'adjustTimer', mode: 'set', seconds: 1200 }],
  ['cho nồi xương thêm 5 phút', { type: 'adjustTimer', mode: 'add', seconds: 300 }],
  ['hủy hẹn giờ', { type: 'cancelTimer', all: false }],
  ['xóa hết chuông', { type: 'cancelTimer', all: true }],
  ['tắt chuông', { type: 'stopAlarm' }],
  ['tắt báo thức đi', { type: 'stopAlarm' }],
  ['còn bao lâu', { type: 'timerStatus' }],
  ['còn mấy phút nữa', { type: 'timerStatus' }],
  ['hết giờ chưa', { type: 'timerStatus' }],
  // Dừng nói, tạm dừng nghe, thoát.
  ['dừng lại', { type: 'stopSpeaking' }],
  ['im đi', { type: 'stopSpeaking' }],
  ['thôi đủ rồi', { type: 'stopSpeaking' }],
  ['tạm dừng', { type: 'pause' }],
  ['tắt mic đi', { type: 'pause' }],
  ['thoát', { type: 'exit' }],
  ['thôi không nấu nữa', { type: 'exit' }],
  // Chưa xong.
  ['chưa xong', { type: 'notDone' }],
  ['đợi chút', { type: 'notDone' }],
  ['chưa', { type: 'notDone' }],
  // Khẩu phần.
  ['nấu cho 6 người', { type: 'servings', servings: 6 }],
  ['đổi thành hai người', { type: 'servings', servings: 2 }],
  ['khẩu phần bốn người', { type: 'servings', servings: 4 }],
  // Nhiều ý trong một câu: làm theo thứ tự, đổi bước sau cùng.
  ['hẹn 10 phút rồi qua bước tiếp', [{ type: 'timer', seconds: 600 }, { type: 'done' }]],
  ['xong rồi hẹn giờ 15 phút', [{ type: 'timer', seconds: 900 }, { type: 'done' }]],
  [
    'thêm 5 phút rồi đọc lại',
    [{ type: 'adjustTimer', mode: 'add', seconds: 300 }, { type: 'repeat' }],
  ],
  ['qua bước tiếp và hẹn 10 phút', [{ type: 'timer', seconds: 600 }, { type: 'done' }]],
  ['tắt chuông rồi sang bước tiếp', [{ type: 'stopAlarm' }, { type: 'done' }]],
  ['hẹn 10 phút rồi tắt bếp', { type: 'timer', seconds: 600, label: 'Tắt bếp' }],
  // Câu hỏi (kể cả ngoài lề) → Chú Rồng trả lời, không đoán thành lệnh.
  ['thay nước mắm bằng gì', { type: 'question' }],
  ['món này bao nhiêu calo', { type: 'question' }],
  ['hôm nay thời tiết sao', { type: 'question' }],
  ['kể chuyện cười đi', { type: 'question' }],
  ['cá bị dính chảo rồi làm sao', { type: 'question' }],
  ['không có me thì dùng gì thay', { type: 'question' }],
  ['lửa to hay nhỏ', { type: 'question' }],
  ['nấu cho 6 người thì cần bao nhiêu cá', { type: 'question' }],
  ['bước 3 nấu bao lâu', { type: 'question' }],
  // Tiếng ồn/từ đệm.
  ['ờ', { type: 'unknown' }],
  ['à', { type: 'unknown' }],
];

describe('cook voice corpus', () => {
  it('covers at least 80 realistic utterances', () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(80);
  });

  it.each(CORPUS)('"%s"', (text, expected) => {
    const commands = parseVoiceCommands(text, EVENING, { ingredients: INGREDIENTS });
    const list = Array.isArray(expected) ? expected : [expected];
    expect(commands).toHaveLength(list.length);
    list.forEach((item, index) => expect(commands[index]).toMatchObject(item));
  });
});

describe('utterance cleanup', () => {
  it('fixes common recognition slips and drops the wake word', () => {
    expect(cleanUtterance('Chú Rồng ơi, song rồi')).toBe('xong rồi');
    expect(cleanUtterance('hẹn dờ 10 phúc')).toBe('hẹn giờ 10 phút');
    expect(cleanUtterance('ờ à típ đi')).toBe('tiếp đi');
    // Không bỏ hết câu khi chỉ có từ đệm.
    expect(cleanUtterance('ờ')).toBe('ờ');
  });

  it('counts only meaningful words', () => {
    expect(coreWordCount('rồng ơi làm ơn hẹn giờ 10 phút giúp mình nhé')).toBe(4);
  });

  it('keeps the original wording for questions sent to the assistant', () => {
    expect(parseVoiceCommand('Rồng ơi, kể chuyện cười đi?')).toEqual({
      type: 'question',
      text: 'Rồng ơi, kể chuyện cười đi?',
    });
  });
});
