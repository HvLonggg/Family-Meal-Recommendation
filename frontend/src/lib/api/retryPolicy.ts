/**
 * Chính sách thử lại khi gọi API. Tách khỏi client.ts để nơi cấu hình TanStack Query vẫn dùng
 * được khi test giả lập client. Nhận diện lỗi theo hình dạng (status/code) của ApiError.
 */
export const REQUEST_TIMEOUT_CODE = 'REQUEST_TIMEOUT';
/** Không tới được máy chủ (mất mạng thật, Wi‑Fi không có Internet, DNS, CORS do cổng lỗi…). */
export const NETWORK_ERROR_CODE = 'NETWORK_ERROR';

interface ApiLikeError {
  status: number;
  code: string;
  retryAfter?: number;
}

function isApiLikeError(error: unknown): error is ApiLikeError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as ApiLikeError).status === 'number' &&
    typeof (error as ApiLikeError).code === 'string'
  );
}

/** Lỗi do máy chủ quá tải: không tự thử lại ngay (đợi Retry-After, tránh dồn thêm tải). */
export function isServerBusyError(error: unknown) {
  if (!isApiLikeError(error)) return false;
  return (
    error.code === 'OVERLOADED' ||
    error.code === REQUEST_TIMEOUT_CODE ||
    (error.status === 429 && !error.code.endsWith('_RATE_LIMITED'))
  );
}

/** Lỗi tạm thời đáng thử lại: không tới được máy chủ hoặc cổng/proxy trả 502/503/504. */
export function isTransientError(error: unknown) {
  if (!isApiLikeError(error) || isServerBusyError(error) || error.code === 'MAINTENANCE') {
    return false;
  }
  return error.code === NETWORK_ERROR_CODE || [502, 503, 504].includes(error.status);
}

const MAX_QUERY_RETRIES = 2;

/**
 * TanStack Query (chỉ đọc dữ liệu): thử lại tối đa 2 lần cho lỗi mạng/502/503/504.
 * Không thử lại lỗi 4xx, 500 (lỗi xử lý, thử lại vẫn lỗi) hay khi máy chủ báo quá tải.
 * Ghi dữ liệu (mutation) không bao giờ tự thử lại: POST không đảm bảo idempotent.
 */
export function shouldRetryQuery(failureCount: number, error: unknown) {
  return failureCount < MAX_QUERY_RETRIES && isTransientError(error);
}

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 15_000;

/** Chờ giữa các lần thử lại: theo Retry-After nếu có, không thì lũy thừa 2 kèm độ lệch ngẫu nhiên. */
export function queryRetryDelay(failureCount: number, error: unknown, random = Math.random) {
  const retryAfter = isApiLikeError(error) ? error.retryAfter : undefined;
  if (typeof retryAfter === 'number' && retryAfter > 0) {
    return Math.min(RETRY_MAX_MS, retryAfter * 1000);
  }
  const exponential = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failureCount);
  // "Full jitter" một nửa: tránh hàng loạt trình duyệt cùng thử lại một lúc khi máy chủ vừa dậy.
  return Math.round(exponential / 2 + random() * (exponential / 2));
}
