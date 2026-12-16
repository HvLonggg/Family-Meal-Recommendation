import { useId } from 'react';

import { AppIcon } from '@/components/common/AppIcon';
import { planDishImage } from '@/components/planner/planDishImage';
import type { PlanItem } from '@/data/plannerApi';
import { recipeText } from '@/data/recipes';
import { useI18n } from '@/features/i18n/I18nContext';
import { PLAN_MEALS, type PlanSlot } from '@/features/planner/addToPlan';
import {
  fastingDayName,
  formatDayMonth,
  formatWeekdayDate,
  isoToLocalDate,
  type VegetarianState,
} from '@/features/planner/plannerCalendar';
import { lunarFromIsoDate, numericLunarLabel } from '@/lib/lunarCalendar';

/** Bữa có quá số món này thì chỉ hiện món đầu và chip "+K món". */
const VISIBLE_DISHES = 2;

interface AddToPlanWeekProps {
  days: string[];
  today: string;
  slot: PlanSlot;
  onSelect: (slot: PlanSlot) => void;
  groupedItems: Map<string, PlanItem[]>;
  vegetarianOf: (date: string) => VegetarianState;
  loading: boolean;
  disabled: boolean;
}

/** Lịch tuần dạng danh sách: mỗi ngày một hàng, mỗi bữa một ô chọn (nút radio có nhãn). */
export function AddToPlanWeek({
  days,
  today,
  slot,
  onSelect,
  groupedItems,
  vegetarianOf,
  loading,
  disabled,
}: AddToPlanWeekProps) {
  const { locale, t } = useI18n();
  const groupName = useId();

  return (
    <fieldset className="add-plan__week" disabled={disabled}>
      <legend className="visually-hidden">{t('Chọn ngày và bữa ăn')}</legend>
      {days.map((day) => {
        const solar = isoToLocalDate(day);
        const lunar = lunarFromIsoDate(day);
        const fasting = fastingDayName(lunar, t);
        const isToday = day === today;
        const isPast = day < today;
        const vegetarian = vegetarianOf(day).vegetarian;
        const dayLabel = formatWeekdayDate(solar, locale);
        const classes = ['add-plan__day'];
        if (isToday) classes.push('is-today');
        if (isPast) classes.push('is-past');
        if (vegetarian) classes.push('is-vegetarian');
        return (
          <div
            aria-label={
              vegetarian
                ? t('{date} · ngày ăn chay', { date: formatWeekdayDate(solar, locale, true) })
                : formatWeekdayDate(solar, locale, true)
            }
            className={classes.join(' ')}
            data-day={day}
            key={day}
            role="group"
          >
            <div className="add-plan__day-head">
              <span className="add-plan__weekday">
                {new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(solar)}
              </span>
              <strong className="add-plan__date">{formatDayMonth(solar, locale)}</strong>
              <small className="add-plan__alt-date">
                {t('ÂL {date}', { date: numericLunarLabel(lunar) })}
                {fasting ? <em> · {fasting}</em> : null}
              </small>
              <span className="add-plan__badges">
                {isToday ? <span className="add-plan__badge is-today">{t('Hôm nay')}</span> : null}
                {isPast ? <span className="add-plan__badge is-past">{t('Đã qua')}</span> : null}
                {vegetarian ? (
                  <span className="add-plan__badge is-veg" title={t('Ngày ăn chay')}>
                    <AppIcon name="leaf" size={11} /> {t('Chay')}
                  </span>
                ) : null}
              </span>
            </div>
            {PLAN_MEALS.map((meal) => {
              const items = groupedItems.get(`${day}:${meal.id}`) ?? [];
              const names = items.map((item) => recipeText(item.recipe.name));
              const shown = items.length > VISIBLE_DISHES ? items.slice(0, 1) : items;
              const hidden = items.length - shown.length;
              const summaryId = `${groupName}-${day}-${meal.id}`;
              return (
                <label className="add-plan__slot" key={meal.id}>
                  <input
                    aria-describedby={summaryId}
                    aria-label={t('Thêm món vào {meal} {date}', {
                      meal: t(meal.label).toLocaleLowerCase(locale),
                      date: dayLabel,
                    })}
                    checked={slot.date === day && slot.meal === meal.id}
                    className="visually-hidden"
                    disabled={isPast}
                    name={groupName}
                    onChange={() => onSelect({ date: day, meal: meal.id })}
                    type="radio"
                  />
                  <span className="add-plan__slot-body">
                    <span className="add-plan__meal-name">{t(meal.label)}</span>
                    {items.length ? (
                      <span className="add-plan__planned" title={names.join('\n')}>
                        {shown.map((item) => (
                          <span className="add-plan__dish" key={item.id}>
                            <img
                              alt=""
                              {...planDishImage(item.recipe.slug, item.recipe.image_path, '22px')}
                            />
                            <span>{recipeText(item.recipe.name)}</span>
                          </span>
                        ))}
                        {hidden ? (
                          <span className="add-plan__more">
                            {t('+{count} món', { count: hidden })}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="add-plan__empty">{loading ? '…' : t('Trống')}</span>
                    )}
                    <span aria-hidden="true" className="add-plan__check">
                      <AppIcon name="check" size={12} />
                    </span>
                  </span>
                  <span className="visually-hidden" id={summaryId}>
                    {items.length ? t('Đã có: {names}', { names: names.join(', ') }) : t('Trống')}
                  </span>
                </label>
              );
            })}
          </div>
        );
      })}
    </fieldset>
  );
}
