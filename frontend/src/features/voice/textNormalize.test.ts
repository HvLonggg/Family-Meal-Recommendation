import { describe, expect, it } from 'vitest';

import {
  isVietnameseSyllable,
  normalizeForSpeech,
  prepareSpeech,
  segmentLanguages,
  splitIntoSpeechChunks,
  stripForSpeech,
  toVoiceLanguage,
  vietnameseNumber,
  wordLanguage,
} from '@/features/voice/textNormalize';

const vi = (text: string) => normalizeForSpeech(text, 'vi');
const en = (text: string) => normalizeForSpeech(text, 'en');

describe('vietnameseNumber', () => {
  it.each([
    [0, 'không'],
    [1, 'một'],
    [5, 'năm'],
    [10, 'mười'],
    [11, 'mười một'],
    [14, 'mười bốn'],
    [15, 'mười lăm'],
    [20, 'hai mươi'],
    [21, 'hai mươi mốt'],
    [24, 'hai mươi tư'],
    [25, 'hai mươi lăm'],
    [100, 'một trăm'],
    [105, 'một trăm lẻ năm'],
    [110, 'một trăm mười'],
    [115, 'một trăm mười lăm'],
    [180, 'một trăm tám mươi'],
    [200, 'hai trăm'],
    [1000, 'một nghìn'],
    [1005, 'một nghìn không trăm lẻ năm'],
    [1050, 'một nghìn không trăm năm mươi'],
    [1500, 'một nghìn năm trăm'],
    [2026, 'hai nghìn không trăm hai mươi sáu'],
    [10_000, 'mười nghìn'],
    [150_000, 'một trăm năm mươi nghìn'],
    [1_200_000, 'một triệu hai trăm nghìn'],
    [3_000_000_000, 'ba tỷ'],
  ])('%i → %s', (value, words) => {
    expect(vietnameseNumber(value)).toBe(words);
  });
});

describe('normalizeForSpeech (tiếng Việt)', () => {
  it.each([
    ['Cho 200g thịt ba chỉ vào nồi.', 'Cho hai trăm gam thịt ba chỉ vào nồi.'],
    [
      'Nướng ở 180°C trong 10-15 phút.',
      'Nướng ở một trăm tám mươi độ C trong mười đến mười lăm phút.',
    ],
    ['Thêm 1kg xương ống và 2l nước.', 'Thêm một ki lô gam xương ống và hai lít nước.'],
    ['Pha 500ml nước dùng.', 'Pha năm trăm mi li lít nước dùng.'],
    ['Thêm 1/2 muỗng cf muối.', 'Thêm nửa muỗng cà phê muối.'],
    [
      'Thêm 2 muỗng cf đường, 1 tbsp nước mắm và 1 tsp tiêu.',
      'Thêm hai muỗng cà phê đường, một muỗng canh nước mắm và một muỗng cà phê tiêu.',
    ],
    ['Dùng 1.5 kg gạo.', 'Dùng một ki lô gam rưỡi gạo.'],
    ['Hầm 1,5 giờ cho mềm.', 'Hầm một giờ rưỡi cho mềm.'],
    ['Thêm 1 1/2 chén nước.', 'Thêm một chén rưỡi nước.'],
    ['Đổ 0,5 lít sữa.', 'Đổ nửa lít sữa.'],
    ['Tỉ lệ đường là 1.5.', 'Tỉ lệ đường là một phẩy năm.'],
    ['Nồng độ 0,25 thôi.', 'Nồng độ không phẩy hai mươi lăm thôi.'],
    ['Lấy 1/2 thôi.', 'Lấy nửa thôi.'],
    ['Chỉ cần 1/2.', 'Chỉ cần một nửa.'],
    ['Thêm 3/4 chén bột.', 'Thêm ba phần tư chén bột.'],
    ['Nhân đôi công thức x2.', 'Nhân đôi công thức nhân hai.'],
    ['Giảm 30% đường.', 'Giảm ba mươi phần trăm đường.'],
    ['Ăn lúc 7:30 sáng.', 'Ăn lúc bảy giờ rưỡi sáng.'],
    ['Hẹn 18:00 nhé.', 'Hẹn mười tám giờ nhé.'],
    ['Nấu xong lúc 11:45.', 'Nấu xong lúc mười một giờ bốn mươi lăm phút.'],
    ['Bước 3: Rửa sạch rau.', 'Bước ba: Rửa sạch rau.'],
    ['Món thứ 1 trên 3: Canh chua.', 'Món thứ nhất trên ba: Canh chua.'],
    ['Món thứ 4 là chè.', 'Món thứ tư là chè.'],
    ['Ướp 2h rồi nướng 15p.', 'Ướp hai giờ rồi nướng mười lăm phút.'],
    ['Hầm 1h30 cho nhừ.', 'Hầm một giờ ba mươi cho nhừ.'],
    ['Giá khoảng 50k một phần.', 'Giá khoảng năm mươi nghìn một phần.'],
    ['Tổng 1.500.000đ cho cả mâm.', 'Tổng một triệu năm trăm nghìn đồng cho cả mâm.'],
    ['Lò vi sóng 800W trong 2 phút.', 'Lò vi sóng tám trăm oát trong hai phút.'],
    ['Chiên ngập dầu ~5 phút.', 'Chiên ngập dầu khoảng năm phút.'],
    ['Khoảng 2–3 quả trứng.', 'Khoảng hai đến ba quả trứng.'],
    ['Gọi 0901234567 để đặt.', 'Gọi không chín không một hai ba bốn năm sáu bảy để đặt.'],
    ['Đặt mâm ngày 12/5 nhé.', 'Đặt mâm ngày mười hai tháng năm nhé.'],
    ['Món này 350 kcal.', 'Món này ba trăm năm mươi ki lô ca lo.'],
    ['Có thể dùng muối/tiêu.', 'Có thể dùng muối hoặc tiêu.'],
    ['Thịt & rau.', 'Thịt và rau.'],
    ['Nồi 24cm là vừa.', 'Nồi hai mươi tư xen ti mét là vừa.'],
    ['Có 21 món.', 'Có hai mươi mốt món.'],
  ])('%s', (input, spoken) => {
    expect(vi(input)).toBe(spoken);
  });
});

describe('normalizeForSpeech (tiếng Anh)', () => {
  it.each([
    ['Bake at 180°C for 10-15 min.', 'Bake at 180 degrees Celsius for 10 to 15 minutes.'],
    ['Add 1 tbsp fish sauce & 2 tsp sugar.', 'Add 1 tablespoon fish sauce and 2 teaspoons sugar.'],
    ['Use 1/2 cup water.', 'Use one half cup water.'],
  ])('%s', (input, spoken) => {
    expect(en(input)).toBe(spoken);
  });
});

describe('stripForSpeech', () => {
  it('bỏ markdown, emoji, liên kết và chú thích nguồn', () => {
    const markdown = [
      '## Canh chua cá 🐟',
      '**Nguyên liệu** chính:',
      '- Cá lóc *tươi*',
      '- Me chua [1]',
      'Xem thêm [công thức](https://bepviet.vn/recipes/canh-chua) hoặc https://example.com.',
      '```js',
      'console.log(1)',
      '```',
      '1. Rửa cá',
    ].join('\n');
    expect(stripForSpeech(markdown)).toBe(
      'Canh chua cá. Nguyên liệu chính: Cá lóc tươi. Me chua. Xem thêm công thức hoặc. 1, Rửa cá.',
    );
  });

  it('bỏ bảng markdown nhưng giữ chữ', () => {
    expect(stripForSpeech('| Món | Phút |\n|---|---|\n| Phở | 30 |')).toBe('Món, Phút. Phở, 30.');
  });

  it('mũi tên thành dấu phẩy', () => {
    expect(stripForSpeech('Sơ chế → ướp → nướng')).toBe('Sơ chế, ướp, nướng.');
  });
});

describe('splitIntoSpeechChunks', () => {
  it('đoạn đầu ngắn để nói ngay, các câu sau gộp lại', () => {
    const text =
      'Mình bắt đầu nhé. Rửa sạch thịt. Để ráo nước. Thái miếng vừa ăn. Ướp với nước mắm, đường, tiêu trong mười lăm phút.';
    const chunks = splitIntoSpeechChunks(text);
    expect(chunks[0]).toBe('Mình bắt đầu nhé.');
    expect(chunks.join(' ')).toBe(text);
    expect(chunks.length).toBe(2);
  });

  it('câu dài cắt theo dấu phẩy và không vượt giới hạn', () => {
    const sentence = `${'Cho hành tím phi thơm vào nồi, '.repeat(12)}đảo đều tay.`;
    const chunks = splitIntoSpeechChunks(sentence, { firstMax: 60, max: 120 });
    expect(chunks[0]!.length).toBeLessThanOrEqual(60);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(120);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(sentence.replace(/\s+/g, ' ').trim());
  });

  it('câu không dấu phẩy vẫn cắt theo từ', () => {
    const chunks = splitIntoSpeechChunks('một '.repeat(60).trim(), { firstMax: 40, max: 80 });
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(80);
  });

  it('chữ rỗng → không có đoạn nào', () => {
    expect(splitIntoSpeechChunks('  ... ')).toEqual([]);
  });
});

describe('nhận diện ngôn ngữ', () => {
  it('âm tiết Việt không dấu', () => {
    for (const word of ['pho', 'banh', 'nuoc', 'nguyen', 'khuyen', 'thit', 'canh', 'gio'])
      expect(isVietnameseSyllable(word)).toBe(true);
    for (const word of ['croissant', 'steak', 'air', 'fryer', 'salad', 'pizza', 'sushi', 'tea'])
      expect(isVietnameseSyllable(word)).toBe(false);
  });

  it('từ trong câu tiếng Việt', () => {
    expect(wordLanguage('nướng', 'vi')).toBe('vi');
    expect(wordLanguage('croissant', 'vi')).toBe('en');
    expect(wordLanguage('BBQ', 'vi')).toBeNull();
    expect(wordLanguage('pan', 'vi')).toBe('en');
    expect(wordLanguage('café', 'en')).toBe('en');
    expect(wordLanguage('phở', 'en')).toBe('vi');
  });
});

describe('segmentLanguages', () => {
  it('từ tiếng Anh trong câu tiếng Việt đọc bằng giọng Anh', () => {
    expect(segmentLanguages('Cho bơ vào air fryer, nướng mười phút.', 'vi')).toEqual([
      { text: 'Cho bơ vào', lang: 'vi' },
      { text: 'air fryer,', lang: 'en' },
      { text: 'nướng mười phút.', lang: 'vi' },
    ]);
  });

  it('nhiều từ tiếng Anh rời rạc', () => {
    expect(segmentLanguages('Ăn kèm croissant hoặc steak đều ngon.', 'vi')).toEqual([
      { text: 'Ăn kèm', lang: 'vi' },
      { text: 'croissant', lang: 'en' },
      { text: 'hoặc', lang: 'vi' },
      { text: 'steak', lang: 'en' },
      { text: 'đều ngon.', lang: 'vi' },
    ]);
  });

  it('từ có dấu không bị kéo sang giọng Anh', () => {
    expect(segmentLanguages('Dọn steak và salad ra đĩa.', 'vi').map((p) => p.lang)).toEqual([
      'vi',
      'en',
      'vi',
      'en',
      'vi',
    ]);
  });

  it('câu tiếng Việt thuần chỉ có một đoạn', () => {
    expect(segmentLanguages('Canh chua cá lóc, ăn với cơm nóng.', 'vi')).toEqual([
      { text: 'Canh chua cá lóc, ăn với cơm nóng.', lang: 'vi' },
    ]);
  });

  it('tên món tiếng Việt trong câu tiếng Anh đọc bằng giọng Việt', () => {
    expect(segmentLanguages('Tonight try Bánh mì thit nướng with pickles.', 'en')).toEqual([
      { text: 'Tonight try', lang: 'en' },
      { text: 'Bánh mì thit nướng', lang: 'vi' },
      { text: 'with pickles.', lang: 'en' },
    ]);
  });

  it('câu tiếng Anh có café vẫn giọng Anh', () => {
    expect(segmentLanguages('Order a café latte.', 'en')).toEqual([
      { text: 'Order a café latte.', lang: 'en' },
    ]);
  });
});

describe('prepareSpeech', () => {
  it('chuẩn hóa, tách đoạn và gắn ngôn ngữ', () => {
    const pieces = prepareSpeech(
      '**Bước 2:** Làm nóng air fryer ở 180°C trong 5 phút 🔥. Sau đó cho 200g khoai vào.',
      'vi',
    );
    expect(pieces).toEqual([
      { text: 'Bước hai: Làm nóng', lang: 'vi' },
      { text: 'air fryer', lang: 'en' },
      { text: 'ở một trăm tám mươi độ C trong năm phút.', lang: 'vi' },
      { text: 'Sau đó cho hai trăm gam khoai vào.', lang: 'vi' },
    ]);
  });

  it('toVoiceLanguage', () => {
    expect(toVoiceLanguage('en-US')).toBe('en');
    expect(toVoiceLanguage('vi-VN')).toBe('vi');
    expect(toVoiceLanguage(undefined)).toBe('vi');
  });
});
