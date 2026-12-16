import { describe, expect, it } from 'vitest';

import {
  clampServings,
  defaultPlanMeal,
  nonVegetarianRecipes,
  plannerDeepLink,
  readPlannerDeepLink,
} from '@/features/planner/addToPlan';
import type { Recipe } from '@/data/recipes';
import { weekDaysIso, weekStartIso } from '@/features/planner/plannerCalendar';

describe('add to plan helpers', () => {
  it('picks the next upcoming meal for one dish and dinner for a full meal set', () => {
    expect(defaultPlanMeal(1, 6)).toBe('breakfast');
    expect(defaultPlanMeal(1, 9)).toBe('lunch');
    expect(defaultPlanMeal(1, 13)).toBe('lunch');
    expect(defaultPlanMeal(1, 14)).toBe('dinner');
    expect(defaultPlanMeal(1, 22)).toBe('dinner');
    expect(defaultPlanMeal(3, 6)).toBe('dinner');
  });

  it('keeps servings within the planner limits', () => {
    expect(clampServings(0)).toBe(1);
    expect(clampServings(4.4)).toBe(4);
    expect(clampServings(99)).toBe(30);
    expect(clampServings(Number.NaN)).toBe(1);
  });

  it('round-trips the planner deep link used for guests', () => {
    const link = plannerDeepLink(['a', 'b'], { date: '2026-12-18', meal: 'lunch' });
    expect(link).toBe('/planner?add=a&add=b&date=2026-12-18&meal=lunch');
    expect(readPlannerDeepLink(new URL(link, 'http://x').searchParams)).toEqual({
      slugs: ['a', 'b'],
      date: '2026-12-18',
      meal: 'lunch',
    });
    expect(plannerDeepLink(['a'])).toBe('/planner?add=a');
  });

  it('ignores malformed date and meal in the deep link', () => {
    const params = new URLSearchParams('add=a&add=a&add=&date=tomorrow&meal=supper');
    expect(readPlannerDeepLink(params)).toEqual({ slugs: ['a'], date: null, meal: null });
  });

  it('finds the vegetarian-incompatible dishes', () => {
    const recipes = [
      { slug: 'a', category: 'Món mặn', tags: [] },
      { slug: 'b', category: 'Món chay', tags: [] },
      { slug: 'c', category: 'Món rau', tags: ['Món chay'] },
    ] as unknown as Recipe[];
    expect(nonVegetarianRecipes(recipes).map((recipe) => recipe.slug)).toEqual(['a']);
  });

  it('builds Monday- and Sunday-first weeks around any day', () => {
    // 2026-12-16 là Thứ Tư; 2026-12-20 là Chủ Nhật.
    expect(weekStartIso('2026-12-16')).toBe('2026-12-14');
    expect(weekStartIso('2026-12-14')).toBe('2026-12-14');
    expect(weekStartIso('2026-12-20')).toBe('2026-12-14');
    expect(weekStartIso('2026-12-16', true)).toBe('2026-12-13');
    expect(weekStartIso('2026-12-20', true)).toBe('2026-12-20');
    expect(weekDaysIso('2026-12-28')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });
});
