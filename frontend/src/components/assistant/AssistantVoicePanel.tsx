import { DragonMascot, type DragonMood } from '@/components/assistant/DragonMascot';
import { AppIcon } from '@/components/common/AppIcon';
import { useI18n } from '@/features/i18n/I18nContext';
import type { BlockedReason, ConversationState } from '@/features/voice';

interface AssistantVoicePanelProps {
  state: Exclude<ConversationState, 'idle'>;
  transcript: string;
  blockedReason: BlockedReason | null;
  mood: DragonMood;
  onResume: () => void;
  onSkip: () => void;
  onStop: () => void;
}

/** Khung trò chuyện rảnh tay: trạng thái nghe/nghĩ/nói và các nút điều khiển. */
export function AssistantVoicePanel({
  blockedReason,
  mood,
  onResume,
  onSkip,
  onStop,
  state,
  transcript,
}: AssistantVoicePanelProps) {
  const { t } = useI18n();
  const title = {
    listening: t('Chú Rồng đang nghe…'),
    thinking: t('Chú Rồng đang nghĩ…'),
    speaking: t('Chú Rồng đang trả lời…'),
    paused: t('Đã tạm dừng nghe'),
    offline: t('Bạn đang ngoại tuyến'),
    blocked: t('Chưa dùng được micro'),
  }[state];
  const blockedText =
    blockedReason === 'no-microphone'
      ? t('Không tìm thấy micro trên thiết bị này.')
      : blockedReason === 'unsupported' || blockedReason === 'language'
        ? t('Trình duyệt này chưa hỗ trợ trò chuyện bằng giọng nói')
        : t('Trình duyệt chưa cho phép dùng micro. Hãy bật quyền micro cho trang này.');
  const hint =
    state === 'blocked'
      ? blockedText
      : state === 'offline'
        ? t('Có mạng lại là Chú Rồng nghe tiếp ngay.')
        : state === 'paused'
          ? t('Lâu rồi không nghe bạn nói. Bấm “Nói tiếp” khi cần nhé.')
          : state === 'speaking'
            ? t('Nói “dừng lại” để ngắt lời Chú Rồng.')
            : transcript || t('Hãy nói điều bạn muốn hỏi, ví dụ “Tối nay ăn gì?”');

  return (
    <div className="rc-voice" role="status">
      <div className={`rc-voice__orb is-${state}`}>
        <DragonMascot mood={mood} size={150} />
      </div>
      <strong>{title}</strong>
      <p>{state === 'listening' || state === 'thinking' ? transcript || hint : hint}</p>
      <div className="rc-voice__actions">
        {state === 'paused' || state === 'blocked' ? (
          <button className="rc-voice__primary" onClick={onResume} type="button">
            <AppIcon name="mic" size={16} /> {t('Nói tiếp')}
          </button>
        ) : null}
        {state === 'speaking' || state === 'thinking' ? (
          <button onClick={onSkip} type="button">
            <AppIcon name="skipForward" size={16} /> {t('Bỏ qua')}
          </button>
        ) : null}
        <button className="rc-voice__stop" onClick={onStop} type="button">
          <AppIcon name="stop" size={16} /> {t('Kết thúc')}
        </button>
      </div>
    </div>
  );
}
