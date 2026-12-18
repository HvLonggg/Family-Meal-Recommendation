import { AppIcon } from '@/components/common/AppIcon';
import type { PushState } from '@/features/cooking/alarm';
import { useI18n } from '@/features/i18n/I18nContext';

/** Trạng thái chuông khi khóa máy (thông báo đẩy) và nút bật. */
export function AlarmSetup({
  compact = false,
  isIos,
  onDismiss,
  onEnable,
  state,
}: {
  compact?: boolean;
  isIos: boolean;
  onDismiss?: () => void;
  onEnable: () => void;
  state: PushState;
}) {
  const { t } = useI18n();
  if (state === 'unsupported') {
    return compact ? null : (
      <p className="cook-alarm cook-alarm--muted">
        <AppIcon name="bell" size={18} />
        {isIos
          ? t(
              'Trên iPhone: bấm Chia sẻ → "Thêm vào MH chính" rồi mở Bếp Việt từ đó để chuông kêu cả khi khóa máy.',
            )
          : t('Trình duyệt này không hỗ trợ thông báo; chuông chỉ kêu khi ứng dụng đang mở.')}
      </p>
    );
  }
  return (
    <div className={`cook-alarm${compact ? ' cook-alarm--compact' : ''}`}>
      <AppIcon name="bell" size={18} />
      <span>
        {state === 'push'
          ? t('Chuông sẽ báo cả khi bạn tắt màn hình hoặc chuyển sang ứng dụng khác.')
          : state === 'local'
            ? t(
                'Chuông báo khi ứng dụng còn mở. Trình duyệt hoặc máy chủ chưa hỗ trợ thông báo đẩy nên khi khóa máy có thể không kêu.',
              )
            : state === 'granted'
              ? t('Bấm "Bật chuông" để nhận chuông cả khi bạn khóa màn hình.')
              : state === 'denied'
                ? t(
                    'Bạn đã chặn thông báo. Mở Cài đặt → Ứng dụng → Bếp Việt (hoặc Chrome) → Thông báo để bật lại.',
                  )
                : t('Cho phép thông báo để chuông kêu cả khi bạn tắt màn hình.')}
      </span>
      {state === 'default' || state === 'granted' ? (
        <button className="button button--outline" onClick={onEnable} type="button">
          {t('Bật chuông')}
        </button>
      ) : null}
      {onDismiss ? (
        <button
          aria-label={t('Ẩn gợi ý bật chuông')}
          className="cook-alarm__dismiss"
          onClick={onDismiss}
          type="button"
        >
          <AppIcon name="close" size={16} />
        </button>
      ) : null}
    </div>
  );
}
