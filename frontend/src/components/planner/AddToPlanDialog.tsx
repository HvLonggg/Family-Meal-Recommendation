import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { AppIcon } from '@/components/common/AppIcon';
import { AddToPlanWeek } from '@/components/planner/AddToPlanWeek';
import { planDishImage } from '@/components/planner/planDishImage';
import { PlanAddedToast, type PlanAddedNotice } from '@/components/planner/PlanAddedToast';
import { addPlanItem, addPlanMeal, type PlannerMealType } from '@/data/plannerApi';
import type { Recipe } from '@/data/recipes';
import { DEFAULT_PREFERENCES, useDefaultServings } from '@/features/account/preferences';
import { useAuth } from '@/features/auth/AuthContext';
import { LoginRequiredDialog } from '@/features/auth/LoginRequiredDialog';
import { useI18n } from '@/features/i18n/I18nContext';
import {
  MAX_PLAN_SERVINGS,
  PLAN_MEALS,
  clampServings,
  defaultPlanMeal,
  nonVegetarianRecipes,
  plannerDeepLink,
  type PlanSlot,
} from '@/features/planner/addToPlan';
import {
  addDaysIso,
  formatDayMonth,
  formatWeekdayDate,
  isoToLocalDate,
  resolveVegetarianDay,
  vegetarianOverrides,
  vegetarianRulesFrom,
  weekDaysIso,
  weekStartIso,
} from '@/features/planner/plannerCalendar';
import { invalidatePlannerQueries } from '@/features/planner/plannerCache';
import { usePlannerWeek } from '@/features/planner/usePlannerWeek';
import { requireOnline } from '@/features/system/networkToastStore';
import { errorMessage } from '@/lib/errors';
import { vietnamHour, vietnamToday } from '@/lib/lunarCalendar';

import './add-to-plan-dialog.css';

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/** Phần tử Tab được tới; trong một nhóm radio chỉ ô đang chọn là điểm dừng. */
function tabbableIn(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || element.checked) {
      return true;
    }
    return !root.querySelector(`input[type="radio"][name="${element.name}"]:checked`);
  });
}

interface AddToPlanDialogProps {
  open: boolean;
  onClose: () => void;
  /** Một món thì thêm riêng món đó; nhiều món thì thêm cả mâm vào cùng một bữa. */
  recipes: Recipe[];
  /** Khẩu phần ban đầu; mặc định theo thiết lập gia đình. */
  servings?: number;
  /** Bữa chọn sẵn; mặc định theo giờ hiện tại (một món) hoặc bữa tối (cả mâm). */
  defaultMeal?: PlannerMealType;
}

/**
 * Hộp thoại thêm món hoặc cả mâm vào kế hoạch ngay tại chỗ: chọn ngày và bữa trên lịch tuần,
 * lưu xong hiện thông báo kèm lối tắt sang trang Kế hoạch. Luôn gắn sẵn trong trang để thông báo
 * còn hiện sau khi hộp thoại đóng; khách chỉ bị mời đăng nhập lúc bấm lưu.
 */
export function AddToPlanDialog({
  open,
  onClose,
  recipes,
  servings,
  defaultMeal,
}: AddToPlanDialogProps) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<PlanAddedNotice | null>(null);
  const [loginReturnTo, setLoginReturnTo] = useState<string | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  // Giữ `closeLogin` ổn định dù trang truyền `onClose` mới mỗi lần vẽ: hộp thoại đăng nhập
  // đặt lại tiêu điểm mỗi khi hàm đóng đổi.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const closeLogin = useCallback(() => {
    setLoginReturnTo(null);
    onCloseRef.current();
  }, []);
  const slugs = recipes.map((recipe) => recipe.slug);

  return (
    <>
      {open && recipes.length > 0 && loginReturnTo === null
        ? createPortal(
            <AddToPlanPanel
              defaultMeal={defaultMeal}
              onClose={onClose}
              onRequireLogin={(slot) => setLoginReturnTo(plannerDeepLink(slugs, slot))}
              onSaved={(saved) => {
                setNotice((current) => ({ ...saved, id: (current?.id ?? 0) + 1 }));
                onClose();
              }}
              recipes={recipes}
              servings={servings}
            />,
            document.body,
          )
        : null}
      <LoginRequiredDialog
        description={t(
          'Đăng nhập để lưu món vào kế hoạch của bạn. Món và bữa bạn vừa chọn sẽ được giữ lại sau khi đăng nhập.',
        )}
        onClose={closeLogin}
        open={open && loginReturnTo !== null}
        returnTo={loginReturnTo ?? undefined}
      />
      {notice ? <PlanAddedToast notice={notice} onDismiss={dismissNotice} /> : null}
    </>
  );
}

interface AddToPlanPanelProps extends Pick<AddToPlanDialogProps, 'servings' | 'defaultMeal'> {
  recipes: Recipe[];
  onClose: () => void;
  onRequireLogin: (slot: PlanSlot) => void;
  onSaved: (saved: Omit<PlanAddedNotice, 'id'>) => void;
}

function AddToPlanPanel({
  recipes,
  servings: initialServings,
  defaultMeal,
  onClose,
  onRequireLogin,
  onSaved,
}: AddToPlanPanelProps) {
  const { user } = useAuth();
  const { locale, t } = useI18n();
  const queryClient = useQueryClient();
  const preferences = user?.preferences ?? DEFAULT_PREFERENCES;
  const householdServings = useDefaultServings();
  const sundayFirst = preferences.week_start === 'sunday';
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Ngày và giờ theo Việt Nam, chốt một lần lúc mở hộp thoại.
  const [today] = useState(() => vietnamToday());
  const currentWeek = weekStartIso(today, sundayFirst);
  const [weekStart, setWeekStart] = useState(currentWeek);
  const [slot, setSlot] = useState<PlanSlot>(() => ({
    date: today,
    meal: defaultMeal ?? defaultPlanMeal(recipes.length, vietnamHour()),
  }));
  const [count, setCount] = useState(() => clampServings(initialServings ?? householdServings));
  const [notice, setNotice] = useState('');

  const viewed = usePlannerWeek(user?.id, weekStart);
  const chosen = usePlannerWeek(user?.id, weekStartIso(slot.date, sundayFirst));
  const overrides = useMemo(
    () => vegetarianOverrides(viewed.marks.data, chosen.marks.data),
    [viewed.marks.data, chosen.marks.data],
  );
  const rules = vegetarianRulesFrom(preferences);
  const vegetarianOf = (date: string) => resolveVegetarianDay(date, overrides, rules);

  const blockedDishes = vegetarianOf(slot.date).vegetarian ? nonVegetarianRecipes(recipes) : [];
  const plannedSlugs = new Set(
    (chosen.grouped.get(`${slot.date}:${slot.meal}`) ?? []).map((item) => item.recipe.slug),
  );
  const allPlanned = recipes.every((recipe) => plannedSlugs.has(recipe.slug));
  const mealLabel = PLAN_MEALS.find((meal) => meal.id === slot.meal)?.label ?? '';
  const slotDate = formatWeekdayDate(isoToLocalDate(slot.date), locale);

  const save = useMutation({
    meta: { networkFailureToast: 'planner' },
    mutationFn: async (target: { slot: PlanSlot; servings: number }) => {
      const payload = {
        plan_date: target.slot.date,
        meal_type: target.slot.meal,
        servings: target.servings,
      };
      const [single] = recipes;
      if (recipes.length === 1 && single) {
        await addPlanItem({ ...payload, recipe_slug: single.slug });
        return { added: 1, existing: 0 };
      }
      const result = await addPlanMeal({
        ...payload,
        recipe_slugs: recipes.map((recipe) => recipe.slug),
      });
      return { added: result.items.length, existing: result.already_planned };
    },
    onSuccess: (result, target) => {
      void invalidatePlannerQueries(queryClient, user?.id);
      if (!result.added) {
        setNotice(t('Các món bạn chọn đã có trong bữa ăn này.'));
        return;
      }
      onSaved({ date: target.slot.date, meal: target.slot.meal, existing: result.existing });
    },
  });

  const blockedMessage = blockedDishes.length
    ? t('Ngày ăn chay chỉ nhận món chay. Không thêm được: {names}. Hãy chọn ngày khác.', {
        names: blockedDishes.map((recipe) => recipe.name).join(', '),
      })
    : allPlanned
      ? recipes.length === 1
        ? t('Món này đã có trong bữa ăn đã chọn.')
        : t('Các món bạn chọn đã có trong bữa ăn này.')
      : '';
  const canConfirm = !blockedMessage && slot.date >= today && !save.isPending;

  const confirm = () => {
    if (!canConfirm) return;
    if (!user) {
      onRequireLogin(slot);
      return;
    }
    if (!requireOnline('planner')) return;
    setNotice('');
    save.mutate({ slot, servings: count });
  };

  // Lấy tiêu điểm vào ô đang chọn khi mở và trả về nút đã mở hộp thoại khi đóng.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('input[type="radio"]:checked')?.focus();
    return () => previous?.focus?.();
  }, []);

  // Esc đóng; Tab giữ trong hộp thoại kể cả khi tiêu điểm đã rời ra ngoài (bấm vào vùng trống).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      const dialog = dialogRef.current;
      if (event.key !== 'Tab' || !dialog) return;
      const items = tabbableIn(dialog);
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const weekEnd = addDaysIso(weekStart, 6);
  const range = `${formatDayMonth(isoToLocalDate(weekStart), locale)} – ${formatDayMonth(isoToLocalDate(weekEnd), locale)}`;
  const names = recipes.map((recipe) => recipe.name).join(' · ');

  return (
    <div
      className="modal-backdrop add-plan-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-describedby={descriptionId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="modal add-plan"
        ref={dialogRef}
        role="dialog"
      >
        <header className="add-plan__head">
          <div className="add-plan__thumbs" aria-hidden="true">
            {recipes.slice(0, 3).map((recipe) => (
              <img alt="" key={recipe.slug} {...planDishImage(recipe.slug, recipe.image, '48px')} />
            ))}
          </div>
          <div className="add-plan__title">
            <h2 id={titleId}>
              {recipes.length > 1 ? t('Thêm cả mâm vào kế hoạch') : t('Thêm vào kế hoạch')}
            </h2>
            <p id={descriptionId}>{names}</p>
          </div>
          <button
            aria-label={t('Đóng')}
            className="icon-button add-plan__close"
            onClick={onClose}
            type="button"
          >
            <AppIcon name="close" size={18} />
          </button>
        </header>

        <div className="add-plan__body">
          <div className="add-plan__toolbar">
            <div className="add-plan__week-nav">
              <button
                aria-label={t('Xem tuần trước')}
                className="icon-button add-plan__nav add-plan__nav--prev"
                disabled={weekStart <= currentWeek}
                onClick={() => setWeekStart((current) => addDaysIso(current, -7))}
                type="button"
              >
                <AppIcon name="arrow" size={18} />
              </button>
              <div className="add-plan__week-label">
                <strong>{weekStart === currentWeek ? t('Tuần này') : t('Kế hoạch tuần')}</strong>
                <span>{range}</span>
              </div>
              <button
                aria-label={t('Xem tuần tiếp theo')}
                className="icon-button add-plan__nav"
                onClick={() => setWeekStart((current) => addDaysIso(current, 7))}
                type="button"
              >
                <AppIcon name="arrow" size={18} />
              </button>
            </div>
            <div aria-label={t('Khẩu phần')} className="add-plan__servings" role="group">
              <button
                aria-label={t('Giảm khẩu phần')}
                disabled={count <= 1 || save.isPending}
                onClick={() => setCount((current) => clampServings(current - 1))}
                type="button"
              >
                <AppIcon name="minus" size={14} />
              </button>
              <span aria-live="polite">{t('{count} người', { count })}</span>
              <button
                aria-label={t('Tăng khẩu phần')}
                disabled={count >= MAX_PLAN_SERVINGS || save.isPending}
                onClick={() => setCount((current) => clampServings(current + 1))}
                type="button"
              >
                <AppIcon name="plus" size={14} />
              </button>
            </div>
          </div>

          {viewed.items.isError ? (
            <p className="add-plan__message is-error" role="alert">
              {t('Chưa tải được kế hoạch')}{' '}
              <button onClick={() => void viewed.items.refetch()} type="button">
                {t('Thử tải lại')}
              </button>
            </p>
          ) : null}
          <AddToPlanWeek
            days={weekDaysIso(weekStart)}
            disabled={save.isPending}
            groupedItems={viewed.grouped}
            loading={viewed.items.isLoading}
            onSelect={setSlot}
            slot={slot}
            today={today}
            vegetarianOf={vegetarianOf}
          />
        </div>
        {blockedMessage || notice || save.isError ? (
          <div className="add-plan__alerts">
            {blockedMessage ? (
              <p
                className={`add-plan__message ${blockedDishes.length ? 'is-warning' : 'is-info'}`}
                role={blockedDishes.length ? 'alert' : 'status'}
              >
                {blockedMessage}
              </p>
            ) : null}
            {notice ? (
              <p className="add-plan__message is-info" role="status">
                {notice}
              </p>
            ) : null}
            {save.isError ? (
              <p className="add-plan__message is-error" role="alert">
                {errorMessage(save.error, t)}
              </p>
            ) : null}
          </div>
        ) : null}

        <footer className="add-plan__foot">
          <p className="add-plan__summary">
            <AppIcon name="calendar" size={16} />
            <span>{t('Sẽ thêm vào {date} · {meal}', { date: slotDate, meal: t(mealLabel) })}</span>
          </p>
          <button
            className="button button--primary"
            disabled={!canConfirm}
            onClick={confirm}
            type="button"
          >
            {save.isPending ? t('Đang lưu…') : t('Thêm vào kế hoạch')}
          </button>
        </footer>
      </div>
    </div>
  );
}
