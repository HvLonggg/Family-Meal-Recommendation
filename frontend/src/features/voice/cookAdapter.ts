import { getTtsEngine, type TtsEngine } from '@/features/voice/ttsEngine';
import { toVoiceLanguage } from '@/features/voice/textNormalize';

/**
 * Thay thế trực tiếp cho `speakSequence` (features/cooking/speech.ts) chạy trên bộ đọc mới:
 * cùng chữ ký, `onDone` gọi đúng một lần (kể cả khi bị hủy), trả về hàm hủy.
 * CookModePage chỉ cần đổi import để dùng giọng neural + giọng trình duyệt tốt nhất:
 *   import { speakSequence } from '@/features/voice';
 */
export function speakSequence(
  text: string,
  lang: string,
  onDone: () => void,
  onWord?: (length: number, charIndex: number) => void,
  onStart?: (spokenText: string) => void,
  engine: TtsEngine = getTtsEngine(),
) {
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    onDone();
  };
  const handle = engine.speak(text, {
    language: toVoiceLanguage(lang),
    style: 'warm',
    interrupt: true,
    onStart,
    onWord,
  });
  void handle.done.then(done);
  return () => {
    finished = true;
    handle.cancel();
  };
}
