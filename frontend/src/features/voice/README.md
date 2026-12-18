# features/voice — bộ máy giọng nói

Dùng chung cho Chú Rồng (khung chat) và chế độ nấu ("Vào bếp"). Import từ `@/features/voice`.

## 1. Đọc to: `useTts()` / `getTtsEngine()`

```ts
const tts = useTts();
tts.speak('Bước 2: phi thơm 2 củ hành tím.', { language: 'vi', id: 'step-2' });
tts.cancel(); // im ngay
tts.state; // { status: 'idle' | 'speaking', piece, utteranceId, backend: 'neural' | 'browser' | null }
tts.speakingId; // id lời đang đọc (nút "đọc to" của từng tin nhắn)
```

`speak(text, options)` trả về `{ id, spokenText, done: Promise<'done' | 'cancelled'>, cancel }`.

| Tùy chọn    | Mặc định | Ý nghĩa                                                              |
| ----------- | -------- | -------------------------------------------------------------------- |
| `language`  | `'vi'`   | Ngôn ngữ chính của câu                                               |
| `style`     | `'warm'` | `'warm'` hoặc `'calm'`                                               |
| `interrupt` | `true`   | `false` = xếp hàng sau lời đang đọc                                  |
| `id`        | tự sinh  | Hiện ở `state.utteranceId`                                           |
| `onStart`   |          | Nhận toàn bộ văn bản sẽ đọc (dựng khẩu hình `useLipSync().begin`)    |
| `onWord`    |          | `(length, charIndex)`; `length` 0 = đầu một đoạn (`useLipSync.sync`) |

Hành vi:

- Văn bản được chuẩn hóa (`textNormalize.ts`): bỏ markdown/emoji/URL/[1]; `200g` → "hai trăm gam",
  `180°C` → "một trăm tám mươi độ C", `1,5 kg` → "một ki lô gam rưỡi", `10-15 phút`, `1/2`,
  `muỗng cf`, `tbsp`, `x2`, `%`, `7:30`, `thứ 4`, tiền `50k`… Tách đoạn ngắn (đoạn đầu ≤ 90 ký tự để
  bắt đầu nói ngay, các đoạn sau ≤ 170 — tránh lỗi Chrome tự dừng sau ~15 giây).
- Gắn ngôn ngữ từng đoạn: từ tiếng Anh trong câu Việt ("air fryer", "croissant", "steak") đọc giọng
  Anh; tên món Việt có dấu trong câu tiếng Anh đọc giọng Việt.
- Giọng neural: `GET /voice/status` (tải trước bằng `preload()`), `POST /voice/tts` cho từng đoạn,
  tải trước 1–2 đoạn kế tiếp, phát qua MỘT thẻ `<audio>`; LRU 24 URL trong bộ nhớ (thu hồi khi bỏ)
  - Cache Storage `bv-voice-tts-v1` (300 mục) giữa các phiên vì trình duyệt không HTTP-cache POST.
- Dự phòng giọng trình duyệt: 503 `TTS_UNAVAILABLE`/lỗi mạng → giọng trình duyệt, kiểm tra lại sau
  10 phút; 429 → nghỉ theo `Retry-After`; 422 → chỉ đoạn đó dùng giọng trình duyệt; ngoại tuyến hoặc
  bị chặn tự phát âm thanh → giọng trình duyệt (mở khóa ở cú chạm đầu tiên).
- Chọn giọng trình duyệt theo thứ hạng: "… Online (Natural)" (Edge) → Google tiếng Việt / Google US
  English → Linh / Samantha (iOS)…; không bao giờ gán giọng sai ngôn ngữ (không có thì chỉ đặt
  `lang`). Chờ `voiceschanged` (Android không phát thì hỏi lại mỗi 100 ms, tối đa 1,5 giây), chốt an
  toàn khi trình duyệt quên phát `end`, `resume()` khi tab hiện lại.

## 2. Hội thoại rảnh tay: `useVoiceConversation(options)`

```ts
const voice = useVoiceConversation({
  language, // 'vi' | 'en'
  onUserTurn: (text, signal) => reply, // string | null | AsyncIterable<string> | { deltas, final }
  commandsFirst: (text) => handled, // boolean | Promise<boolean> — lệnh tại chỗ (bước tiếp, hẹn giờ…)
  style: 'warm',
  bargeIn: true, // nghe "dừng lại" trong lúc đang nói
});
voice.state; // 'idle' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'blocked' | 'offline'
voice.interimTranscript; // lời người dùng đang nói
voice.lastUserText;
voice.lastReply;
voice.blockedReason; // 'permission' | 'no-microphone' | 'unsupported' | 'language'
voice.turnFailed;
voice.active;
voice.supported; // { recognition, synthesis, conversation }
voice.start(); // gọi trong onClick (mở khóa âm thanh)
voice.stop();
voice.resume(); // sau 'paused'
voice.interrupt(); // nút "Bỏ qua": im ngay và nghe
voice.speak(text, { onStart, onWord }); // nói ngoài lượt (đọc bước), nói xong tự nghe lại
```

Luật lượt lời:

- Chốt lượt sau kết quả cuối + 1,1 giây im lặng; 2,2 giây nếu câu dừng ở từ nối/từ đệm ("và",
  "rồi", "là", "mà", "thì", "ừm", "à"… — "xong rồi", "được rồi" không tính); chỉ có kết quả tạm
  (Safari) thì chốt sau 2,6 giây.
- Ghép kết quả nhận dạng bằng `mergeTranscripts` (Chrome Android trả kết quả tích lũy/lặp lại:
  "hẹn", "hẹn giờ", "hẹn giờ 10 phút" → chỉ giữ bản đủ nhất); nhận diện bị ngắt khi mới có kết quả
  tạm vẫn giữ phần đã nghe. Câu nghe được ngay sau khi nói (≤ 4 giây) mà chỉ là một đoạn ≥ 4 từ
  trong lời vừa đọc thì coi là tiếng loa vọng lại và bỏ qua (`isOwnEcho`).
- Bán song công: khi đang nghĩ/nói chỉ nghe từ khóa dừng (`isBargeInStop`/`isStopSpeaking`), bỏ qua
  tiếng của chính mình lọt vào micro; nói "dừng lại" → im ngay, nghe tiếp.
- Nói xong tự nghe tiếp. Nhận diện tự dừng/`no-speech`/`network`/`aborted` → khởi động lại có giãn
  cách; quá nhiều lỗi liên tiếp hoặc 3 phút không ai nói → `'paused'`. Micro bị chặn → `'blocked'`.
  Mất mạng → `'offline'`, không gửi lượt, có mạng lại thì nghe tiếp.
- Trả lời dạng luồng: đọc câu đầu ngay khi tới. Dạng `{ deltas, final }` (xem AssistantWidget):
  đọc câu trọn vẹn từ `deltas`, khi có `final` (sự kiện `done` của máy chủ) chỉ đọc phần chưa đọc.

## 3. Chế độ nấu (CookModePage)

CookModePage dùng `useVoiceConversation` (nút "Trò chuyện"):

- `commandsFirst`: lệnh ngắn rõ ràng (`parseVoiceCommand`: xong/đọc lại/quay lại/hẹn giờ/chuông…) xử lý
  ngay trên máy, xác nhận bằng lời ngắn có nhiều cách nói (`cookScript.ts`, `vary`). Câu tự nhiên
  có ý hành động ("nhắc mình khi ngâm me xong") hỏi phụ bếp (`askCompanion`) để ra hành động.
- Câu hỏi tự do (`isFreeQuestion`) → `onUserTurn` gửi Chú Rồng dạng luồng với `mode: 'voice'` và
  `context: { recipe_slug, step_index: CookStep.dishStep - 1 }`; câu trả lời được đọc ngay từ câu đầu.
- Đọc bước bằng `voice.speak(...)` (kèm khẩu hình); chuông kêu, hỏi thăm thì xếp hàng chờ tới lúc
  không ai đang nói/nghĩ (không nói đè). "Dừng lại" ngắt lời trên máy tính; điện thoại dùng nút
  "Dừng nói" (`bargeIn: false` để tránh micro làm tắt tiếng loa).

## Cần thử trên máy thật

Autoplay/mở khóa trên iOS Safari và Android TWA, chất lượng giọng trình duyệt từng máy, tiếng vọng
khi nghe trong lúc phát loa (`bargeIn: false` nếu máy hay tự ngắt), tiếng "bíp" khi Android khởi
động lại nhận diện, hành vi khi tab ẩn/khóa màn hình.
