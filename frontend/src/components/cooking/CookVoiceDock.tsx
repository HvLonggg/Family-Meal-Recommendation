import { useEffect, useRef, useState } from 'react';

import { DragonMascot, type DragonMood, type Viseme } from '@/components/assistant/DragonMascot';
import { AppIcon } from '@/components/common/AppIcon';
import { useI18n } from '@/features/i18n/I18nContext';
import type { BlockedReason, ConversationState } from '@/features/voice';

/** Trạng thái hiển thị của khung giọng nói (gộp hội thoại + lời đọc ngoài lượt). */
export type DockState = ConversationState | 'off';

interface CookVoiceDockProps {
  state: DockState;
  speaking: boolean;
  thinking: boolean;
  supported: boolean;
  blockedReason: BlockedReason | null;
  transcript: string;
  lastUser: string;
  lastDragon: string;
  mood: DragonMood;
  viseme?: Viseme;
  openness?: number;
  onToggle: () => void;
  onResume: () => void;
  onHush: () => void;
  onSend: (text: string) => void;
}

/**
 * Khung trò chuyện với Chú Rồng ở cuối màn hình nấu: mặt rồng + dòng trạng thái/phụ đề lời đang
 * nói, nút "Trò chuyện" (bật/tắt nghe rảnh tay) và nút "Dừng nói". Gõ chữ nằm sau nút bàn phím.
 */
export function CookVoiceDock({
  blockedReason,
  lastDragon,
  lastUser,
  mood,
  onHush,
  onResume,
  onSend,
  onToggle,
  openness,
  speaking,
  state,
  supported,
  thinking,
  transcript,
  viseme,
}: CookVoiceDockProps) {
  const { t } = useI18n();
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (typing) inputRef.current?.focus();
  }, [typing]);

  // Trạng thái nhìn thấy: đang nói/nghĩ ưu tiên hơn đang nghe (kể cả khi tắt nghe rảnh tay).
  const shown: DockState = speaking
    ? 'speaking'
    : thinking
      ? 'thinking'
      : state === 'speaking' || state === 'thinking'
        ? 'listening'
        : state;
  const on = state !== 'off' && state !== 'idle' && state !== 'blocked';
  const blockedText =
    blockedReason === 'no-microphone'
      ? t('Không tìm thấy micro trên thiết bị này.')
      : blockedReason === 'unsupported' || blockedReason === 'language'
        ? t('Trình duyệt này chưa hỗ trợ trò chuyện bằng giọng nói')
        : t('Trình duyệt chưa cho phép dùng micro. Hãy bật quyền micro cho trang này.');
  const label: Record<DockState, string> = {
    off: t('Chú Rồng phụ bếp'),
    idle: t('Chú Rồng phụ bếp'),
    listening: t('Đang nghe…'),
    thinking: t('Chú Rồng đang nghĩ…'),
    speaking: t('Chú Rồng đang nói…'),
    paused: t('Đã tạm dừng nghe'),
    blocked: t('Chưa dùng được micro'),
    offline: t('Bạn đang ngoại tuyến'),
  };
  const hint =
    shown === 'blocked'
      ? blockedText
      : shown === 'offline'
        ? t('Có mạng lại là Chú Rồng nghe tiếp ngay.')
        : shown === 'paused'
          ? t('Lâu rồi không nghe bạn nói. Bấm “Nói tiếp” khi cần nhé.')
          : '';
  const caption =
    transcript || hint
      ? null
      : lastDragon ||
        (on
          ? t('Cứ nói “xong rồi”, “đọc lại”, “hẹn giờ 10 phút” hoặc hỏi mình bất cứ điều gì.')
          : '');

  const send = () => {
    const text = typed.trim();
    if (!text) return;
    onSend(text);
    setTyped('');
  };

  return (
    <section aria-label={t('Chú Rồng phụ bếp')} className={`cook-dock is-${shown}`}>
      <div className="cook-dock__row">
        <span aria-hidden="true" className="cook-dock__avatar">
          <DragonMascot
            mood={mood}
            openness={speaking ? openness : undefined}
            size={52}
            variant="face"
            viseme={speaking ? viseme : undefined}
          />
          <span className="cook-dock__ring" />
        </span>
        <div className="cook-dock__caption">
          <span className="cook-dock__state" role="status">
            <span aria-hidden="true" className="cook-dock__wave">
              <i />
              <i />
              <i />
            </span>
            <span className="cook-dock__label">{label[shown]}</span>
          </span>
          <div className="cook-dock__lines">
            {transcript ? (
              <p className="cook-dock__line is-user is-interim">“{transcript}”</p>
            ) : (
              <>
                {lastUser && (shown === 'thinking' || lastDragon) ? (
                  <p className="cook-dock__line is-user">“{lastUser}”</p>
                ) : null}
                {hint ? <p className="cook-dock__line is-hint">{hint}</p> : null}
                {caption ? <p className="cook-dock__line is-dragon">{caption}</p> : null}
              </>
            )}
          </div>
        </div>
        <div className="cook-dock__actions">
          {speaking ? (
            <button
              aria-label={t('Dừng nói ngay')}
              aria-keyshortcuts="Escape"
              className="cook-dock__hush"
              onClick={onHush}
              type="button"
            >
              <AppIcon name="stop" size={18} />
              <span>{t('Dừng nói')}</span>
            </button>
          ) : (
            <button
              aria-controls="cook-type"
              aria-expanded={typing}
              aria-label={t('Gõ câu hỏi')}
              className="cook-icon-button"
              onClick={() => setTyping((value) => !value)}
              type="button"
            >
              <AppIcon name="message" size={20} />
            </button>
          )}
          {shown === 'paused' ? (
            <button className="cook-dock__mic is-on" onClick={onResume} type="button">
              <AppIcon name="mic" size={20} />
              <span>{t('Nói tiếp')}</span>
            </button>
          ) : (
            <button
              aria-pressed={on}
              className={`cook-dock__mic${on ? ' is-on' : ''}`}
              disabled={!supported}
              onClick={onToggle}
              title={
                supported ? undefined : t('Trình duyệt này chưa hỗ trợ trò chuyện bằng giọng nói')
              }
              type="button"
            >
              <AppIcon name={on ? 'mic' : 'headphones'} size={20} />
              <span>{t('Trò chuyện')}</span>
            </button>
          )}
        </div>
      </div>
      {/* Lời Chú Rồng cho trình đọc màn hình (vùng live luôn có sẵn để đọc được thay đổi). */}
      <p aria-live="polite" className="visually-hidden">
        {lastDragon}
      </p>
      {typing ? (
        <form
          className="cook-dock__type"
          id="cook-type"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <input
            aria-label={t('Nói với Chú Rồng')}
            maxLength={500}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setTyping(false);
              }
            }}
            placeholder={t('Hỏi Chú Rồng… (vd: cá bị dính chảo thì sao?)')}
            ref={inputRef}
            value={typed}
          />
          <button
            aria-label={t('Gửi cho Chú Rồng')}
            className="button button--primary"
            disabled={!typed.trim()}
            type="submit"
          >
            <AppIcon name="send" size={18} />
          </button>
        </form>
      ) : null}
    </section>
  );
}
