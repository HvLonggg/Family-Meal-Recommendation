import { AppIcon } from '@/components/common/AppIcon';
import { formatClock } from '@/features/cooking/durations';
import { isRinging, type CookTimer } from '@/features/cooking/useCookTimers';
import { useI18n } from '@/features/i18n/I18nContext';

interface CookTimerTrayProps {
  timers: CookTimer[];
  now: number;
  onDone: (timer: CookTimer) => void;
  onSnooze: (timer: CookTimer) => void;
  onAddMinute: (timer: CookTimer) => void;
  onCancel: (timer: CookTimer) => void;
}

/**
 * Khay chuông nhỏ nổi phía trên thanh điều khiển: mỗi chuông một viên gọn (tên + giờ còn lại);
 * chuông đang kêu thì nở ra với hai nút lớn "Xong rồi" / "+5 phút".
 */
export function CookTimerTray({
  now,
  onAddMinute,
  onCancel,
  onDone,
  onSnooze,
  timers,
}: CookTimerTrayProps) {
  const { t } = useI18n();
  if (!timers.length) return null;
  return (
    <section aria-label={t('Chuông hẹn giờ')} className="cook-tray">
      <ul className="cook-tray__list">
        {timers.map((timer) => {
          const ringing = isRinging(timer, now);
          return (
            <li className={`cook-timer${ringing ? ' is-ringing' : ''}`} key={timer.id}>
              <span aria-hidden="true" className="cook-timer__icon">
                <AppIcon name="bell" size={18} />
              </span>
              <span className="cook-timer__text">
                <strong title={timer.label}>{timer.label}</strong>
                {/* Chuông đang kêu: đọc ngay cho trình đọc màn hình (role=alert). */}
                <span className="cook-timer__clock" role={ringing ? 'alert' : undefined}>
                  {ringing ? t('Hết giờ!') : formatClock((timer.dueAt - now) / 1000)}
                </span>
              </span>
              {ringing ? (
                <span className="cook-timer__actions">
                  <button
                    className="button button--primary"
                    onClick={() => onDone(timer)}
                    type="button"
                  >
                    {t('Xong rồi')}
                  </button>
                  <button
                    className="button button--outline"
                    onClick={() => onSnooze(timer)}
                    type="button"
                  >
                    {t('+5 phút')}
                  </button>
                </span>
              ) : (
                <span className="cook-timer__actions">
                  <button
                    aria-label={t('Thêm 1 phút cho {label}', { label: timer.label })}
                    className="cook-icon-button cook-icon-button--small"
                    onClick={() => onAddMinute(timer)}
                    type="button"
                  >
                    +1
                  </button>
                  <button
                    aria-label={t('Hủy chuông {label}', { label: timer.label })}
                    className="cook-icon-button cook-icon-button--small"
                    onClick={() => onCancel(timer)}
                    type="button"
                  >
                    <AppIcon name="close" size={16} />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
