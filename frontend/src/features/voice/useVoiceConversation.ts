import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { isOffline } from '@/features/system/networkToastStore';
import {
  VoiceConversation,
  type ConversationDeps,
  type ConversationOptions,
} from '@/features/voice/conversation';
import { createBrowserRecognition, recognitionConstructor } from '@/features/voice/recognition';
import { getTtsEngine } from '@/features/voice/ttsEngine';

function watchBrowserEnvironment(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
    document.removeEventListener('visibilitychange', onChange);
  };
}

export function browserConversationDeps(): ConversationDeps {
  return {
    createRecognition: createBrowserRecognition,
    tts: getTtsEngine(),
    isOnline: () => !isOffline(),
    isHidden: () => document.visibilityState === 'hidden',
    watchEnvironment: watchBrowserEnvironment,
  };
}

/**
 * Hội thoại giọng nói rảnh tay cho React. `deps` chỉ dùng khi tạo lần đầu (test truyền bộ giả).
 * Tùy chọn (`onUserTurn`, `language`…) luôn lấy bản mới nhất, không cần useCallback.
 */
export function useVoiceConversation(options: ConversationOptions, deps?: ConversationDeps) {
  const [conversation] = useState(
    () => new VoiceConversation(options, deps ?? browserConversationDeps()),
  );
  useEffect(() => {
    conversation.setOptions(options);
  });
  useEffect(() => () => conversation.stop(), [conversation]);

  const snapshot = useSyncExternalStore(
    conversation.subscribe,
    conversation.getSnapshot,
    conversation.getSnapshot,
  );
  const [recognitionSupported] = useState(() => (deps ? true : Boolean(recognitionConstructor())));
  const [synthesisSupported] = useState(() => (deps ? true : getTtsEngine().supported));

  const start = useCallback(() => {
    if (!deps) {
      // Bấm nút bật = thao tác của người dùng: mở khóa phát âm thanh và tải trước giọng neural.
      const engine = getTtsEngine();
      engine.unlock();
      engine.preload();
    }
    conversation.start();
  }, [conversation, deps]);

  return {
    ...snapshot,
    /** Đang trong chế độ giọng nói (kể cả tạm dừng/ngoại tuyến). */
    active: snapshot.state !== 'idle' && snapshot.state !== 'blocked',
    supported: {
      recognition: recognitionSupported,
      synthesis: synthesisSupported,
      conversation: recognitionSupported && synthesisSupported,
    },
    start,
    stop: useCallback(() => conversation.stop(), [conversation]),
    resume: useCallback(() => conversation.resume(), [conversation]),
    interrupt: useCallback(() => conversation.interrupt(), [conversation]),
    speak: useCallback<VoiceConversation['speak']>(
      (text, speakOptions) => conversation.speak(text, speakOptions),
      [conversation],
    ),
  };
}
