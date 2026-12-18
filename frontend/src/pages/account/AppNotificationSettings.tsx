import { useState } from 'react';

import { AppIcon } from '@/components/common/AppIcon';
import { Toggle } from '@/components/ui/Workspace';
import type { UserPreferences } from '@/features/auth/types';
import {
  enableTimerNotifications,
  notificationPermission,
  type PushState,
} from '@/features/cooking/alarm';
import { getPushConfig, savePushSubscription } from '@/features/cooking/cookingApi';
import { useI18n } from '@/features/i18n/I18nContext';
import '@/components/notifications/notifications.css';

type Update = <K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) => void;

/** Giờ mặc định khớp backend (account/preferences.py). */
const NOTIFICATION_DEFAULTS = {
  push_meal_reminders: true,
  meal_reminder_breakfast: '06:30',
  meal_reminder_lunch: '10:30',
  meal_reminder_dinner: '16:30',
  push_weekly_plan: true,
  weekly_plan_push_time: '19:00',
  push_announcements: true,
  quiet_hours: true,
  quiet_hours_start: '22:00',
  quiet_hours_end: '06:00',
} as const;

type FlagKey = 'push_meal_reminders' | 'push_weekly_plan' | 'push_announcements' | 'quiet_hours';
type TimeKey =
  | 'meal_reminder_breakfast'
  | 'meal_reminder_lunch'
  | 'meal_reminder_dinner'
  | 'weekly_plan_push_time'
  | 'quiet_hours_start'
  | 'quiet_hours_end';

/**
 * Thông báo trong ứng dụng (hộp thông báo + thông báo trên màn hình điện thoại): nhắc bữa,
 * nhắc kế hoạch tuần, tin mới; email bảo mật luôn bật nên không có nút tắt.
 */
export function AppNotificationSettings({
  draft,
  update,
}: {
  draft: UserPreferences;
  update: Update;
}) {
  const { t } = useI18n();
  const [device, setDevice] = useState<PushState>(() => notificationPermission());
  const [busy, setBusy] = useState(false);
  const flag = (key: FlagKey) => draft[key] ?? NOTIFICATION_DEFAULTS[key];
  const clock = (key: TimeKey) => draft[key] ?? NOTIFICATION_DEFAULTS[key];

  const time = (key: TimeKey, label: string, disabled = false) => (
    <label className="notify-time">
      <span>{label}</span>
      <input
        disabled={disabled}
        onChange={(event) => {
          if (/^\d{2}:\d{2}$/.test(event.target.value)) update(key, event.target.value);
        }}
        required
        step={300}
        type="time"
        value={clock(key)}
      />
    </label>
  );

  const enableDevice = async () => {
    setBusy(true);
    try {
      setDevice(await enableTimerNotifications(getPushConfig, savePushSubscription));
    } finally {
      setBusy(false);
    }
  };

  const mealsOn = flag('push_meal_reminders');
  const quietOn = flag('quiet_hours');

  return (
    <div className="notify-settings">
      <div className="notify-settings__device">
        <AppIcon name="bell" size={18} />
        <span>
          {device === 'push'
            ? t('Thiết bị này đã bật thông báo trên màn hình.')
            : device === 'denied'
              ? t(
                  'Thông báo đang bị chặn. Mở Cài đặt → Ứng dụng → Bếp Việt (hoặc Chrome) → Thông báo để bật lại.',
                )
              : device === 'unsupported'
                ? t('Trình duyệt này chưa hỗ trợ thông báo; bạn vẫn xem được trong hộp thông báo.')
                : device === 'local'
                  ? t('Máy chủ chưa bật thông báo đẩy; bạn vẫn xem được trong hộp thông báo.')
                  : t(
                      'Bật để nhận lời nhắc ngay trên màn hình điện thoại, kể cả khi đã đóng ứng dụng.',
                    )}
        </span>
        {device === 'default' || device === 'granted' ? (
          <button
            className="button button--outline"
            disabled={busy}
            onClick={() => void enableDevice()}
            type="button"
          >
            {t('Bật trên thiết bị này')}
          </button>
        ) : null}
      </div>
      <Toggle
        checked={mealsOn}
        description={t('Nhắc trước mỗi bữa đã có món trong kế hoạch, kèm tên món.')}
        label={t('Nhắc bữa ăn trong kế hoạch')}
        onChange={(checked) => update('push_meal_reminders', checked)}
      />
      <div className="notify-times">
        {time('meal_reminder_breakfast', t('Bữa sáng'), !mealsOn)}
        {time('meal_reminder_lunch', t('Bữa trưa'), !mealsOn)}
        {time('meal_reminder_dinner', t('Bữa tối'), !mealsOn)}
      </div>
      <Toggle
        checked={flag('push_weekly_plan')}
        description={t('Tối thứ Bảy, chỉ khi tuần tới còn bữa chưa có món.')}
        label={t('Nhắc chuẩn bị kế hoạch tuần mới')}
        onChange={(checked) => update('push_weekly_plan', checked)}
      />
      <div className="notify-times">
        {time('weekly_plan_push_time', t('Giờ nhắc'), !flag('push_weekly_plan'))}
      </div>
      <Toggle
        checked={flag('push_announcements')}
        description={t('Bài viết mới từ Bếp Việt và thông báo cập nhật ứng dụng.')}
        label={t('Tin mới và cập nhật')}
        onChange={(checked) => update('push_announcements', checked)}
      />
      <Toggle
        checked={quietOn}
        description={t('Trong khung giờ này thông báo chỉ vào hộp thư, không hiện lên màn hình.')}
        label={t('Giờ yên lặng')}
        onChange={(checked) => update('quiet_hours', checked)}
      />
      <div className="notify-times">
        {time('quiet_hours_start', t('Từ'), !quietOn)}
        {time('quiet_hours_end', t('Đến'), !quietOn)}
      </div>
      <small className="notify-settings__note">
        <AppIcon name="shield" size={13} />
        {t('Email bảo mật (đổi mật khẩu, đổi email, xóa tài khoản) luôn được gửi để bảo vệ bạn.')}
      </small>
    </div>
  );
}
