import { describe, expect, it } from 'vitest';

import {
  addDaysIso,
  calendarDayMonth,
  formatDayMonth,
  formatLunarRange,
  isVegetarianRecipe,
  isoWeekdayOf,
  matchesVegetarianRule,
  nextVegetarianDays,
  nextLunarFastingDay,
  resolveVegetarianDay,
  upsertVegetarianMark,
  vegetarianOverrides,
  vegetarianRulesFrom,
} from '@/features/planner/plannerCalendar';

describe('planner calendar helpers', () => {
  it('adds days across month and year boundaries without time zone drift', () => {
    expect(addDaysIso('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('lets manual marks override the automatic 1st/15th lunar rule', () => {
    // 2026-09-25 là rằm tháng Tám, 2026-09-23 là ngày thường.
    const overrides = vegetarianOverrides(
      [{ day: '2026-09-25', is_vegetarian: false }],
      [{ day: '2026-09-23', is_vegetarian: true }],
    );
    expect(resolveVegetarianDay('2026-09-25', new Map(), true)).toEqual({
      vegetarian: true,
      source: 'lunar',
    });
    expect(resolveVegetarianDay('2026-09-25', new Map(), false).vegetarian).toBe(false);
    expect(resolveVegetarianDay('2026-09-25', overrides, true)).toEqual({
      vegetarian: false,
      source: 'manual',
    });
    expect(resolveVegetarianDay('2026-09-23', overrides, false)).toEqual({
      vegetarian: true,
      source: 'manual',
    });
  });

  it('applies fixed weekday and month-day rules within the selected months', () => {
    const rules = { lunarDays: false, monthDays: [1, 15], weekdays: [0], months: [] as number[] };
    // 2026-11-30 là Thứ Hai, 2026-11-15 là Chủ Nhật, 2026-11-17 là Thứ Ba.
    expect(resolveVegetarianDay('2026-11-30', new Map(), rules)).toEqual({
      vegetarian: true,
      source: 'rule',
    });
    expect(resolveVegetarianDay('2026-11-15', new Map(), rules).source).toBe('rule');
    expect(resolveVegetarianDay('2026-11-17', new Map(), rules)).toEqual({
      vegetarian: false,
      source: 'none',
    });
    const julyOnly = { ...rules, months: [7] };
    expect(resolveVegetarianDay('2026-11-30', new Map(), julyOnly).vegetarian).toBe(false);
    expect(resolveVegetarianDay('2026-07-15', new Map(), julyOnly).vegetarian).toBe(true);
    expect(resolveVegetarianDay('2026-07-06', new Map(), julyOnly).vegetarian).toBe(true);
    expect(isoWeekdayOf('2026-11-29')).toBe(6);
  });

  it('lets a manual mark override the fixed rule and keeps lunar days off by default', () => {
    const rules = vegetarianRulesFrom({ vegetarian_weekdays: [0] });
    expect(rules.lunarDays).toBe(false);
    const overrides = vegetarianOverrides([{ day: '2026-11-30', is_vegetarian: false }]);
    expect(resolveVegetarianDay('2026-11-30', overrides, rules)).toEqual({
      vegetarian: false,
      source: 'manual',
    });
    // 2026-09-25 là rằm: không tự đánh dấu khi người dùng chưa bật.
    expect(resolveVegetarianDay('2026-09-25', new Map(), vegetarianRulesFrom({}))).toEqual({
      vegetarian: false,
      source: 'none',
    });
    expect(
      resolveVegetarianDay(
        '2026-09-25',
        new Map(),
        vegetarianRulesFrom({ vegetarian_lunar_days: true, calendar_mode: 'lunar' }),
      ).source,
    ).toBe('lunar');
    expect(nextVegetarianDays('2026-11-28', rules, 2)).toEqual(['2026-11-30', '2026-12-07']);
  });

  it('upserts marks in date order', () => {
    const marks = upsertVegetarianMark(
      [{ day: '2026-09-25', is_vegetarian: true }],
      '2026-09-23',
      true,
    );
    expect(upsertVegetarianMark(marks, '2026-09-25', false)).toEqual([
      { day: '2026-09-23', is_vegetarian: true },
      { day: '2026-09-25', is_vegetarian: false },
    ]);
  });

  it('finds the next 1st or 15th lunar day after today', () => {
    expect(nextLunarFastingDay('2026-09-23')).toMatchObject({ value: '2026-09-25', daysAway: 2 });
    const afterFullMoon = nextLunarFastingDay('2026-09-25');
    expect(afterFullMoon?.lunar.day).toBe(1);
    expect(afterFullMoon?.lunar.month).toBe(9);
  });

  it('formats short solar and lunar ranges', () => {
    expect(formatDayMonth(new Date('2026-09-05T12:00:00'), 'vi-VN')).toBe('05/09');
    expect(formatDayMonth(new Date('2026-09-05T12:00:00'), 'en-US')).toBe('09/05');
    expect(formatLunarRange('2026-09-21', '2026-09-27')).toBe('11/8 – 17/8 · Bính Ngọ');
  });

  it('recognises vegetarian recipes by category or tag', () => {
    expect(isVegetarianRecipe({ category: 'Món chay', tags: [] })).toBe(true);
    expect(isVegetarianRecipe({ category: 'Món rau', tags: ['xào', 'Món chay'] })).toBe(true);
    expect(isVegetarianRecipe({ category: 'Món mặn', tags: ['rang'] })).toBe(false);
  });
});

describe('fasting days follow the active calendar', () => {
  const base = { lunarDays: true, monthDays: [], weekdays: [], months: [] };

  it('marks solar 1st and 15th on the solar calendar', () => {
    const rules = { ...base, calendar: 'solar' as const };
    expect(resolveVegetarianDay('2026-12-01', new Map(), rules).vegetarian).toBe(true);
    expect(resolveVegetarianDay('2026-12-15', new Map(), rules).vegetarian).toBe(true);
    expect(resolveVegetarianDay('2026-12-02', new Map(), rules).vegetarian).toBe(false);
  });

  it('marks nothing automatically when the option is off', () => {
    const rules = { ...base, lunarDays: false, calendar: 'solar' as const };
    expect(resolveVegetarianDay('2026-12-01', new Map(), rules).vegetarian).toBe(false);
    expect(resolveVegetarianDay('2026-12-15', new Map(), rules).vegetarian).toBe(false);
  });
});

describe('fixed vegetarian days follow the calendar mode', () => {
  const rulesFor = (
    calendar_mode: 'solar' | 'lunar',
    extra: Parameters<typeof vegetarianRulesFrom>[0] = {},
  ) => vegetarianRulesFrom({ calendar_mode, ...extra });
  const marked = (value: string, rules: ReturnType<typeof vegetarianRulesFrom>) =>
    resolveVegetarianDay(value, new Map(), rules);

  it('reads chosen days as Gregorian days in solar mode', () => {
    const rules = rulesFor('solar', { vegetarian_month_days: [15] });
    expect(marked('2026-09-15', rules)).toEqual({ vegetarian: true, source: 'rule' });
    // 25/9/2026 là rằm tháng Tám âm lịch nhưng không phải ngày 15 dương.
    expect(marked('2026-09-25', rules).vegetarian).toBe(false);
  });

  it('reads the same chosen days as lunar days in lunar mode', () => {
    const rules = rulesFor('lunar', { vegetarian_month_days: [15] });
    expect(marked('2026-09-25', rules)).toEqual({ vegetarian: true, source: 'rule' });
    expect(marked('2026-09-15', rules).vegetarian).toBe(false);
  });

  it('defaults to the solar calendar like the server when the mode is missing', () => {
    const rules = vegetarianRulesFrom({ vegetarian_month_days: [15] });
    expect(rules.calendar).toBe('solar');
    expect(marked('2026-09-15', rules).vegetarian).toBe(true);
  });

  it('filters chosen months by the lunar month, treating a leap month like its twin', () => {
    // 2025 nhuận tháng 6: 25/6 là mùng 1 tháng 6, 25/7 là mùng 1 tháng 6 nhuận, 23/8 là mùng 1 tháng 7.
    const lunar = rulesFor('lunar', { vegetarian_month_days: [1], vegetarian_months: [6] });
    expect(marked('2025-06-25', lunar).vegetarian).toBe(true);
    expect(marked('2025-07-25', lunar).vegetarian).toBe(true);
    expect(marked('2025-08-23', lunar).vegetarian).toBe(false);
    expect(marked('2025-06-01', lunar).vegetarian).toBe(false);
    const solar = rulesFor('solar', { vegetarian_month_days: [1], vegetarian_months: [6] });
    expect(marked('2025-06-01', solar).vegetarian).toBe(true);
    expect(marked('2025-07-01', solar).vegetarian).toBe(false);
    expect(marked('2025-06-25', solar).vegetarian).toBe(false);
  });

  it('keeps weekday rules independent of the calendar but filtered by its months', () => {
    for (const mode of ['solar', 'lunar'] as const) {
      const rules = rulesFor(mode, { vegetarian_weekdays: [0] });
      expect(marked('2026-11-30', rules).vegetarian).toBe(true); // Thứ Hai
      expect(marked('2026-12-01', rules).vegetarian).toBe(false); // Thứ Ba
    }
    // 30/11/2026 là mùng 1 tháng 10 âm lịch.
    expect(
      marked('2026-11-30', rulesFor('lunar', { vegetarian_weekdays: [0], vegetarian_months: [10] }))
        .vegetarian,
    ).toBe(true);
    expect(
      marked('2026-11-30', rulesFor('lunar', { vegetarian_weekdays: [0], vegetarian_months: [11] }))
        .vegetarian,
    ).toBe(false);
  });

  it('only matches the 30th on days that exist in the lunar month', () => {
    const rules = rulesFor('lunar', { vegetarian_month_days: [30] });
    const matched: string[] = [];
    for (let offset = 0; offset < 365; offset += 1) {
      const day = addDaysIso('2026-01-01', offset);
      if (matchesVegetarianRule(day, rules)) matched.push(day);
    }
    expect(matched.length).toBeGreaterThan(0);
    expect(matched.length).toBeLessThan(13);
    for (const day of matched) expect(calendarDayMonth(day, 'lunar').day).toBe(30);
  });

  it('skips solar days that a month does not have', () => {
    const rules = rulesFor('solar', { vegetarian_month_days: [29, 30, 31] });
    expect(matchesVegetarianRule('2026-02-28', rules)).toBe(false);
    expect(matchesVegetarianRule('2026-03-31', rules)).toBe(true);
    expect(matchesVegetarianRule('2026-04-28', rules)).toBe(false);
    expect(matchesVegetarianRule('2026-04-30', rules)).toBe(true);
    // Ranh giới năm: 31/12 dương, và mùng 1 Tết âm lịch rơi vào tháng 2 dương.
    expect(matchesVegetarianRule('2026-12-31', rules)).toBe(true);
    expect(
      matchesVegetarianRule('2026-02-17', rulesFor('lunar', { vegetarian_month_days: [1] })),
    ).toBe(true);
    expect(
      matchesVegetarianRule('2026-02-16', rulesFor('lunar', { vegetarian_month_days: [1] })),
    ).toBe(false);
  });

  it('marks the 1st and 15th by the active calendar and finds the next ones', () => {
    const lunar = rulesFor('lunar', { vegetarian_lunar_days: true });
    expect(marked('2026-09-25', lunar).source).toBe('lunar');
    expect(marked('2026-12-01', lunar).vegetarian).toBe(false);
    const solar = rulesFor('solar', { vegetarian_lunar_days: true });
    expect(marked('2026-12-01', solar).source).toBe('lunar');
    expect(marked('2026-09-25', solar).vegetarian).toBe(false);
    expect(
      nextVegetarianDays('2026-09-20', rulesFor('lunar', { vegetarian_month_days: [15] }), 1),
    ).toEqual(['2026-09-25']);
    expect(
      nextVegetarianDays('2026-09-20', rulesFor('solar', { vegetarian_month_days: [15] }), 1),
    ).toEqual(['2026-10-15']);
  });

  it('lets a manual mark override the calendar rule in both modes', () => {
    const overrides = vegetarianOverrides([{ day: '2026-09-25', is_vegetarian: false }]);
    const lunar = rulesFor('lunar', { vegetarian_month_days: [15] });
    expect(resolveVegetarianDay('2026-09-25', overrides, lunar)).toEqual({
      vegetarian: false,
      source: 'manual',
    });
  });
});
