import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';

import { AppIcon } from '@/components/common/AppIcon';
import type { PlannerMealType } from '@/data/plannerApi';
import { useI18n } from '@/features/i18n/I18nContext';
import { PLAN_MEALS } from '@/features/planner/addToPlan';
import { formatWeekdayDate, isoToLocalDate } from '@/features/planner/plannerCalendar';

import './add-to-plan-dialog.css';

export interface PlanAddedNotice {
  date: string;
  meal: PlannerMealType;
  /** Số món đã có sẵn trong bữa nên không thêm lại. */
  existing: number;
  /** Tăng mỗi lần lưu để thông báo mới đặt lại thời gian tự ẩn. */
  id: number;
}

const NOTICE_MS = 8_000;

/** Thông báo nổi sau khi thêm món vào kế hoạch, kèm lối tắt sang trang Kế hoạch. */
export function PlanAddedToast({
  notice,
  onDismiss,
}: {
  notice: PlanAddedNotice;
  onDismiss: () => void;
}) {
  const { locale, t } = useI18n();

  useEffect(() => {
    const timer = window.setTimeout(onDismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice.id, onDismiss]);

  const mealLabel = PLAN_MEALS.find((meal) => meal.id === notice.meal)?.label ?? '';
  return createPortal(
    <div className="plan-toast" role="status">
      <span aria-hidden="true" className="plan-toast__icon">
        <AppIcon name="check" size={16} />
      </span>
      <div className="plan-toast__body">
        <strong>
          {t('Đã thêm vào {date} · {meal}', {
            date: formatWeekdayDate(isoToLocalDate(notice.date), locale),
            meal: t(mealLabel),
          })}
        </strong>
        {notice.existing ? (
          <small>
            {t('{count} món đã có sẵn nên không thêm lại.', { count: notice.existing })}
          </small>
        ) : null}
      </div>
      <Link className="plan-toast__link" to="/planner">
        {t('Xem kế hoạch')}
      </Link>
      <button
        aria-label={t('Đóng thông báo')}
        className="plan-toast__close"
        onClick={onDismiss}
        type="button"
      >
        <AppIcon name="close" size={14} />
      </button>
    </div>,
    document.body,
  );
}
