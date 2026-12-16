import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import {
  getPlanItems,
  getVegetarianDays,
  plannerItemsQueryKey,
  plannerVegetarianDaysQueryKey,
  type PlanItem,
} from '@/data/plannerApi';
import { addDaysIso } from '@/features/planner/plannerCalendar';

/**
 * Món đã lên kế hoạch và ngày ăn chay đánh dấu tay của một tuần, dùng cùng khóa truy vấn với
 * trang Kế hoạch để hai nơi chia sẻ một bộ nhớ đệm. Khách chưa đăng nhập không gọi máy chủ.
 */
export function usePlannerWeek(userId: string | undefined, weekStart: string) {
  const weekEnd = addDaysIso(weekStart, 6);
  const items = useQuery({
    queryKey: plannerItemsQueryKey(userId, weekStart, weekEnd),
    queryFn: ({ signal }) => getPlanItems(weekStart, weekEnd, signal),
    enabled: Boolean(userId),
  });
  const marks = useQuery({
    queryKey: plannerVegetarianDaysQueryKey(userId, weekStart, weekEnd),
    queryFn: ({ signal }) => getVegetarianDays(weekStart, weekEnd, signal),
    enabled: Boolean(userId),
  });
  const grouped = useMemo(() => {
    const bySlot = new Map<string, PlanItem[]>();
    for (const item of items.data ?? []) {
      const key = `${item.plan_date}:${item.meal_type}`;
      bySlot.set(key, [...(bySlot.get(key) ?? []), item]);
    }
    return bySlot;
  }, [items.data]);
  return { items, marks, grouped };
}
