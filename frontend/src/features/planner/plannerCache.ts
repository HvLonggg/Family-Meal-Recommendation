import type { QueryClient } from '@tanstack/react-query';

import { plannerHistoryQueryKey } from '@/data/plannerApi';

/** Làm mới mọi dữ liệu kế hoạch của người dùng sau khi thêm, sửa hoặc xóa món. */
export function invalidatePlannerQueries(queryClient: QueryClient, userId?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['planner-items', userId] }),
    queryClient.invalidateQueries({ queryKey: plannerHistoryQueryKey(userId) }),
    queryClient.invalidateQueries({ queryKey: ['planner-meal-history', userId] }),
    queryClient.invalidateQueries({ queryKey: ['planner-history-days', userId] }),
    queryClient.invalidateQueries({ queryKey: ['planner-shopping', userId] }),
  ]);
}
