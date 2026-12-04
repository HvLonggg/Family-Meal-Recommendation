import { useCallback, useSyncExternalStore } from 'react';

import { getTtsEngine, type SpeakOptions, type TtsEngine } from '@/features/voice/ttsEngine';

/**
 * Bộ đọc dùng chung trong React: `state` cập nhật theo đoạn đang đọc, `speakingId` là `id` của
 * lời đang đọc (để nút "đọc to" của từng tin nhắn biết mình đang phát).
 */
export function useTts(engine: TtsEngine = getTtsEngine()) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  const speak = useCallback(
    (text: string, options?: SpeakOptions) => engine.speak(text, options),
    [engine],
  );
  const cancel = useCallback(() => engine.cancel(), [engine]);
  return {
    state,
    speaking: state.status === 'speaking',
    speakingId: state.status === 'speaking' ? state.utteranceId : null,
    supported: engine.supported,
    speak,
    cancel,
    preload: useCallback(() => engine.preload(), [engine]),
  };
}
