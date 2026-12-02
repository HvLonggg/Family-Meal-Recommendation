import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type PropsWithChildren } from 'react';

import { PreferenceEffects } from '@/features/account/PreferenceEffects';
import { AuthProvider } from '@/features/auth/AuthContext';
import { I18nProvider } from '@/features/i18n/I18nContext';
import { showNetworkToast, type OnlineFeature } from '@/features/system/networkToastStore';
import { getSystemStatus, subscribeSystemStatus } from '@/features/system/systemStatus';
import {
  isTransientError,
  queryRetryDelay,
  REQUEST_TIMEOUT_CODE,
  shouldRetryQuery,
} from '@/lib/api/retryPolicy';

/**
 * Thao tác ghi không có ô báo lỗi riêng (nút tim lưu món, đánh dấu đã nấu) khai báo
 * `meta: { networkFailureToast: '<tính năng>' }`: lỗi mạng/quá hạn thì báo bằng thẻ nổi
 * thay vì thất bại im lặng.
 */
function reportMutationNetworkFailure(error: unknown, meta: Record<string, unknown> | undefined) {
  const feature = meta?.networkFailureToast as OnlineFeature | undefined;
  if (!feature) return;
  const code = (error as { code?: unknown } | null)?.code;
  if (isTransientError(error) || code === REQUEST_TIMEOUT_CODE) {
    showNetworkToast('save-failed', feature);
  }
}

export function AppProviders({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        mutationCache: new MutationCache({
          onError: (error, _variables, _context, mutation) =>
            reportMutationNetworkFailure(error, mutation.meta),
        }),
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            // Không thử lại ngay khi máy chủ báo quá tải: chờ hết Retry-After rồi tải lại bên dưới.
            retry: shouldRetryQuery,
            retryDelay: (failureCount, error) => queryRetryDelay(failureCount, error),
          },
          mutations: {
            // POST không đảm bảo idempotent: không tự gửi lại để tránh tạo bản ghi trùng.
            retry: false,
          },
        },
      }),
  );

  // Hết thời gian chờ "đang đông khách": tải lại các truy vấn đang hiển thị mà bị lỗi.
  useEffect(() => {
    let previous = getSystemStatus().kind;
    return subscribeSystemStatus(() => {
      const next = getSystemStatus().kind;
      if (previous === 'busy' && next === 'ok') {
        void queryClient.refetchQueries({
          type: 'active',
          predicate: (query) => query.state.status === 'error',
        });
      }
      previous = next;
    });
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <I18nProvider>
          <PreferenceEffects />
          {children}
        </I18nProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
