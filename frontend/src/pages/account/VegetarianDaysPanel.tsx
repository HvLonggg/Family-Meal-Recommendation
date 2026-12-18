import { useState } from 'react';

import { AppIcon } from '@/components/common/AppIcon';
import { Panel, Toggle } from '@/components/ui/Workspace';
import type { CalendarMode, UserPreferences } from '@/features/auth/types';
import { useI18n } from '@/features/i18n/I18nContext';
import type { Translate } from '@/features/i18n/translate';
import {
  formatWeekdayDate,
  nextVegetarianDays,
  vegetarianRulesFrom,
} from '@/features/planner/plannerCalendar';

import './settings-page.css';

/** Thứ theo ISO: 0 = Thứ Hai … 6 = Chủ Nhật (khớp backend). */
const WEEKDAYS = [
  { value: 0, short: 'T2', long: 'Thứ Hai' },
  { value: 1, short: 'T3', long: 'Thứ Ba' },
  { value: 2, short: 'T4', long: 'Thứ Tư' },
  { value: 3, short: 'T5', long: 'Thứ Năm' },
  { value: 4, short: 'T6', long: 'Thứ Sáu' },
  { value: 5, short: 'T7', long: 'Thứ Bảy' },
  { value: 6, short: 'CN', long: 'Chủ Nhật' },
];
// Dương lịch có tới 31 ngày; tháng âm chỉ có 29 hoặc 30 ngày (mùng 1 … 30).
const SOLAR_MONTH_DAYS = Array.from({ length: 31 }, (_, index) => index + 1);
const LUNAR_MONTH_DAYS = SOLAR_MONTH_DAYS.slice(0, 30);
const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

type VegetarianField =
  | 'calendar_mode'
  | 'vegetarian_lunar_days'
  | 'vegetarian_month_days'
  | 'vegetarian_weekdays'
  | 'vegetarian_months';

function toggleNumber(list: number[], value: number) {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value].sort((left, right) => left - right);
}

function joinList(items: string[], t: Translate) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${t('và')} ${items.at(-1)}`;
}

/** Nhãn đọc được của một ngày trong tháng theo lịch: "Ngày 15" (dương), "Mùng 5", "Ngày 15 âm lịch". */
function monthDayLabel(day: number, calendar: CalendarMode, t: Translate) {
  if (calendar === 'solar') return t('Ngày {day}', { day });
  return day <= 10 ? t('Mùng {day}', { day }) : t('Ngày {day} âm lịch', { day });
}

/** Câu tóm tắt quy tắc đang chọn, ví dụ "Thứ Hai hằng tuần, ngày 1 và 15 hằng tháng — tháng 1, 7". */
function describeVegetarianRules(
  preferences: Pick<UserPreferences, VegetarianField>,
  t: Translate,
) {
  const rules = vegetarianRulesFrom(preferences);
  const parts: string[] = [];
  if (rules.weekdays.length) {
    const names = rules.weekdays.map((value) => t(WEEKDAYS[value]?.long ?? ''));
    parts.push(t('{days} hằng tuần', { days: joinList(names, t) }));
  }
  const lunar = rules.calendar === 'lunar';
  if (rules.monthDays.length) {
    const days = joinList(rules.monthDays.map(String), t);
    parts.push(
      lunar ? t('ngày {days} âm lịch hằng tháng', { days }) : t('ngày {days} hằng tháng', { days }),
    );
  }
  let summary = parts.join(', ');
  if (summary && rules.months.length) {
    const months = rules.months.join(', ');
    summary = `${summary} — ${
      lunar ? t('tháng {months} âm lịch', { months }) : t('tháng {months}', { months })
    }`;
  }
  if (rules.lunarDays) {
    const fasting = lunar ? t('mùng 1 và rằm (âm lịch)') : t('ngày 1 và 15 dương lịch');
    summary = summary ? `${summary}; ${fasting}` : fasting;
  }
  return summary;
}

interface VegetarianDaysPanelProps {
  draft: UserPreferences;
  today: string;
  update: <K extends VegetarianField>(key: K, value: UserPreferences[K]) => void;
}

export function VegetarianDaysPanel({ draft, today, update }: VegetarianDaysPanelProps) {
  const { locale, t } = useI18n();
  const weekdays = draft.vegetarian_weekdays ?? [];
  const monthDays = draft.vegetarian_month_days ?? [];
  const months = draft.vegetarian_months ?? [];
  // Số ngày/tháng chọn bên dưới hiểu theo lịch đang dùng: dương thì là ngày dương, âm thì là ngày âm.
  const calendar: CalendarMode = draft.calendar_mode === 'lunar' ? 'lunar' : 'solar';
  const monthDayOptions = calendar === 'lunar' ? LUNAR_MONTH_DAYS : SOLAR_MONTH_DAYS;
  const [monthMode, setMonthMode] = useState<'all' | 'pick'>(months.length ? 'pick' : 'all');
  const summary = describeVegetarianRules(draft, t);
  const upcoming = summary ? nextVegetarianDays(today, vegetarianRulesFrom(draft), 3) : [];
  const dateOf = (value: string) => {
    const [year = 1970, month = 1, day = 1] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  };

  const chooseCalendar = (mode: CalendarMode) => {
    if (mode === calendar) return;
    update('calendar_mode', mode);
    // Tháng âm không có ngày 31: bỏ ngày không còn chọn được để không giữ giá trị vô hình.
    if (mode === 'lunar' && monthDays.includes(31)) {
      update(
        'vegetarian_month_days',
        monthDays.filter((day) => day <= 30),
      );
    }
  };

  const chooseMonthMode = (mode: 'all' | 'pick') => {
    setMonthMode(mode);
    if (mode === 'all' && months.length) update('vegetarian_months', []);
  };

  return (
    <Panel
      className="veg-days"
      description={t(
        'Chọn những ngày cả nhà ăn chay. Lịch kế hoạch sẽ tô vàng các ngày này; bạn vẫn bật/tắt được từng ngày.',
      )}
      icon="leaf"
      id="vegetarian"
      title={t('Ngày ăn chay')}
    >
      <fieldset className="veg-days__group">
        <legend>{t('Tính ngày theo lịch')}</legend>
        <div className="segmented-control segmented-control--soft">
          {(['solar', 'lunar'] as const).map((mode) => (
            <button
              aria-label={
                mode === 'solar'
                  ? t('Tính ngày chay theo dương lịch')
                  : t('Tính ngày chay theo âm lịch')
              }
              aria-pressed={calendar === mode}
              className={calendar === mode ? 'is-active' : ''}
              key={mode}
              onClick={() => chooseCalendar(mode)}
              type="button"
            >
              {mode === 'solar' ? t('Dương lịch') : t('Âm lịch')}
            </button>
          ))}
        </div>
        <small className="veg-days__hint">
          {calendar === 'solar'
            ? t('Ngày và tháng bên dưới tính theo dương lịch.')
            : t(
                'Ngày và tháng bên dưới tính theo âm lịch (mùng 1 đến 30). Đây cũng là lịch hiển thị chính của Kế hoạch.',
              )}
        </small>
      </fieldset>

      <fieldset className="veg-days__group">
        <legend>{t('Hằng tuần')}</legend>
        <div className="veg-days__weekdays">
          {WEEKDAYS.map((day) => {
            const active = weekdays.includes(day.value);
            return (
              <button
                aria-label={t(day.long)}
                aria-pressed={active}
                className={`veg-chip${active ? ' is-active' : ''}`}
                key={day.value}
                onClick={() => update('vegetarian_weekdays', toggleNumber(weekdays, day.value))}
                type="button"
              >
                {t(day.short)}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="veg-days__group">
        <legend>
          {calendar === 'solar'
            ? t('Ngày cố định trong tháng (dương lịch)')
            : t('Ngày cố định trong tháng (âm lịch)')}
        </legend>
        <div className="veg-days__month-grid">
          {monthDayOptions.map((day) => {
            const active = monthDays.includes(day);
            const label = monthDayLabel(day, calendar, t);
            return (
              <button
                aria-label={label}
                title={label}
                aria-pressed={active}
                className={`veg-chip veg-chip--day${active ? ' is-active' : ''}`}
                key={day}
                onClick={() => update('vegetarian_month_days', toggleNumber(monthDays, day))}
                type="button"
              >
                {day}
              </button>
            );
          })}
        </div>
        <small className="veg-days__hint">
          {calendar === 'solar'
            ? t('Tháng không có ngày 29–31 sẽ tự bỏ qua ngày đó.')
            : t(
                'Tháng âm thiếu (29 ngày) không có ngày 30 nên sẽ bỏ qua ngày đó; tháng nhuận tính như tháng cùng số.',
              )}
        </small>
      </fieldset>

      <fieldset className="veg-days__group">
        <legend>{t('Áp dụng cho')}</legend>
        <div className="veg-days__radios">
          <label>
            <input
              checked={monthMode === 'all'}
              name="veg-month-mode"
              onChange={() => chooseMonthMode('all')}
              type="radio"
            />
            {t('Tất cả các tháng')}
          </label>
          <label>
            <input
              checked={monthMode === 'pick'}
              name="veg-month-mode"
              onChange={() => chooseMonthMode('pick')}
              type="radio"
            />
            {t('Chọn tháng')}
          </label>
        </div>
        {monthMode === 'pick' ? (
          <>
            <div className="veg-days__months">
              {MONTHS.map((month) => {
                const active = months.includes(month);
                return (
                  <button
                    aria-label={
                      calendar === 'lunar'
                        ? t('Tháng {month} âm lịch', { month })
                        : t('Tháng {month}', { month })
                    }
                    aria-pressed={active}
                    className={`veg-chip${active ? ' is-active' : ''}`}
                    key={month}
                    onClick={() => update('vegetarian_months', toggleNumber(months, month))}
                    type="button"
                  >
                    {t('Th {month}', { month })}
                  </button>
                );
              })}
            </div>
            {!months.length ? (
              <small className="veg-days__hint">
                {t('Chưa chọn tháng nào nên lịch đang áp dụng cho mọi tháng.')}
              </small>
            ) : null}
          </>
        ) : null}
      </fieldset>

      <Toggle
        checked={draft.vegetarian_lunar_days}
        description={t(
          'Mặc định tắt. Tính theo lịch bạn đang dùng ở Kế hoạch: lịch dương đánh dấu ngày 1 và 15, lịch âm đánh dấu mùng 1 và rằm. Tắt thì không tự đánh dấu.',
        )}
        label={t('Tự đánh dấu ngày 1 và 15 (mùng 1, rằm)')}
        onChange={(value) => update('vegetarian_lunar_days', value)}
      />

      <div aria-live="polite" className={`veg-days__preview${summary ? ' is-set' : ''}`}>
        <AppIcon name="leaf" size={15} />
        <div>
          <strong>
            {summary ? t('Áp dụng: {summary}', { summary }) : t('Chưa có ngày ăn chay cố định.')}
          </strong>
          {upcoming.length ? (
            <small>
              {t('Sắp tới: {dates}', {
                dates: upcoming
                  .map((value) => formatWeekdayDate(dateOf(value), locale))
                  .join(' · '),
              })}
            </small>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
