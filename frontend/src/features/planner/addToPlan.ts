import type { PlannerMealType } from '@/data/plannerApi';
import type { Recipe } from '@/data/recipes';
import { isVegetarianRecipe } from '@/features/planner/plannerCalendar';

/** Một ô trong lịch: một ngày (YYYY-MM-DD) và một bữa. */
export interface PlanSlot {
  date: string;
  meal: PlannerMealType;
}

export const PLAN_MEALS: { id: PlannerMealType; label: string }[] = [
  { id: 'breakfast', label: 'Bữa sáng' },
  { id: 'lunch', label: 'Bữa trưa' },
  { id: 'dinner', label: 'Bữa tối' },
];

export const MAX_PLAN_SERVINGS = 30;

export function clampServings(value: number) {
  const rounded = Math.round(value);
  return Number.isFinite(rounded) ? Math.max(1, Math.min(MAX_PLAN_SERVINGS, rounded)) : 1;
}

/**
 * Bữa mặc định khi thêm vào kế hoạch: cả mâm là bữa tối; một món là bữa sắp tới trong ngày
 * (trước 9 giờ là bữa sáng, trước 14 giờ là bữa trưa, còn lại là bữa tối).
 */
export function defaultPlanMeal(dishCount: number, hour: number): PlannerMealType {
  if (dishCount > 1) return 'dinner';
  if (hour < 9) return 'breakfast';
  if (hour < 14) return 'lunch';
  return 'dinner';
}

/** Các món không chay: bị chặn khi thêm vào ngày ăn chay. */
export function nonVegetarianRecipes(recipes: Recipe[]) {
  return recipes.filter((recipe) => !isVegetarianRecipe(recipe));
}

/** Liên kết trang Kế hoạch tự mở hộp thoại thêm món (dùng cho khách sau khi đăng nhập). */
export function plannerDeepLink(slugs: string[], slot?: PlanSlot) {
  const query = new URLSearchParams();
  for (const slug of slugs) query.append('add', slug);
  if (slot) {
    query.set('date', slot.date);
    query.set('meal', slot.meal);
  }
  return `/planner?${query.toString()}`;
}

export interface PlannerDeepLink {
  slugs: string[];
  date: string | null;
  meal: PlannerMealType | null;
}

/** Đọc `?add=…&date=…&meal=…`; ngày hoặc bữa sai định dạng bị bỏ qua. */
export function readPlannerDeepLink(params: URLSearchParams): PlannerDeepLink {
  const date = params.get('date');
  const meal = PLAN_MEALS.find((item) => item.id === params.get('meal'));
  return {
    slugs: [...new Set(params.getAll('add').filter(Boolean))],
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    meal: meal?.id ?? null,
  };
}
