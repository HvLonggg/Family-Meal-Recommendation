import {
  featureForApiPath,
  isOffline,
  showNetworkToast,
} from '@/features/system/networkToastStore';
import {
  reportBusy,
  reportMaintenance,
  reportReachable,
  reportSlowEnd,
  reportSlowStart,
  reportUnreachable,
} from '@/features/system/systemStatus';
import { NETWORK_ERROR_CODE, REQUEST_TIMEOUT_CODE } from '@/lib/api/retryPolicy';

interface ErrorResponse {
  code: string;
  message: string;
  field_errors: Record<string, string[]>;
  trace_id: string;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';
let accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

interface SessionHandlers {
  /**
   * Gia hạn phiên bằng refresh token (cookie); trả về true nếu có token mới, false nếu máy chủ
   * từ chối phiên. Ném lỗi khi không gia hạn được vì mạng/máy chủ (không đăng xuất).
   */
  refresh: () => Promise<boolean>;
  /** Phiên không gia hạn được: đăng xuất ở giao diện và quay về trang đăng nhập. */
  expired: () => void;
}

let sessionHandlers: SessionHandlers | null = null;

export function setSessionHandlers(handlers: SessionHandlers | null) {
  sessionHandlers = handlers;
}

// Các endpoint xác thực tự xử lý 401 (sai mật khẩu, hết phiên) nên không tự gia hạn.
const isAuthEndpoint = (path: string) => path.startsWith('/auth/');

/** Mã lỗi khi chặn ghi dữ liệu lúc thiết bị ngoại tuyến (không gửi yêu cầu đi). */
export const OFFLINE_CODE = 'OFFLINE';

export class ApiError extends Error {
  readonly code: string;
  readonly fieldErrors: Record<string, string[]>;
  readonly status: number;
  readonly traceId: string;
  /** Giây nên chờ trước khi thử lại (header Retry-After), nếu máy chủ có báo. */
  retryAfter?: number;

  constructor(status: number, payload: ErrorResponse) {
    super(payload.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = payload.code;
    this.fieldErrors = payload.field_errors;
    this.traceId = payload.trace_id;
  }
}

// Cổng/proxy trả các mã này khi máy chủ API không phản hồi (sập, đang khởi động lại).
const GATEWAY_FAILURES = new Set([502, 503, 504]);
// Không để giao diện chờ mãi khi máy chủ quá tải: quá hạn thì báo "đang đông khách".
// Máy chủ gói miễn phí (Render) ngủ khi vắng khách và mất ~30–60 giây để khởi động lại, nên
// đọc dữ liệu được chờ 45 giây; ghi dữ liệu (tải tệp, hỏi Chú Rồng) được chờ lâu hơn.
export const READ_TIMEOUT_MS = 45_000;
export const WRITE_TIMEOUT_MS = 60_000;
// Chờ quá mốc này thì hiện gợi ý "máy chủ đang khởi động / mạng chậm" thay vì vòng xoay im lặng.
export const SLOW_HINT_MS = 8_000;
const TIMEOUT_MESSAGE = 'Phản hồi hơi lâu. Bạn thử lại nhé.';
const NETWORK_MESSAGE = 'Không có kết nối. Kiểm tra mạng rồi thử lại nhé.';
const GENERIC_MESSAGE = 'Đã có lỗi xảy ra. Vui lòng thử lại.';
const GATEWAY_MESSAGE = 'Bếp Việt đang khởi động, thử lại sau giây lát nhé.';
const TOO_LARGE_MESSAGE = 'Nội dung gửi lên quá lớn. Hãy giảm dung lượng tệp rồi thử lại.';
const BAD_RESPONSE_MESSAGE = 'Máy chủ trả về dữ liệu không hợp lệ. Vui lòng thử lại.';

/** Bị hủy chủ động (rời trang, đóng hộp thoại): không phải lỗi để báo người dùng. */
export function isAbortError(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function networkError() {
  return new ApiError(0, {
    code: NETWORK_ERROR_CODE,
    message: NETWORK_MESSAGE,
    field_errors: {},
    trace_id: '',
  });
}

/** Câu báo lỗi theo mã HTTP khi thân phản hồi không phải JSON lỗi chuẩn (trang HTML của proxy…). */
function fallbackMessage(status: number) {
  if (status === 413) return TOO_LARGE_MESSAGE;
  if (GATEWAY_FAILURES.has(status)) return GATEWAY_MESSAGE;
  return GENERIC_MESSAGE;
}

/** Đọc thân lỗi an toàn: JSON đúng dạng thì dùng, còn lại (HTML, rỗng, JSON lạ) dùng câu theo mã. */
async function readErrorPayload(response: Response): Promise<ErrorResponse> {
  const traceId = response.headers.get('X-Request-ID') ?? '';
  const raw = (await response.json().catch(() => null)) as Partial<ErrorResponse> | null;
  if (!raw || typeof raw !== 'object' || typeof raw.message !== 'string' || !raw.message) {
    return {
      code: 'UNEXPECTED_ERROR',
      message: fallbackMessage(response.status),
      field_errors: {},
      trace_id: traceId,
    };
  }
  return {
    code: typeof raw.code === 'string' ? raw.code : 'UNEXPECTED_ERROR',
    message: raw.message,
    field_errors: raw.field_errors && typeof raw.field_errors === 'object' ? raw.field_errors : {},
    trace_id: typeof raw.trace_id === 'string' ? raw.trace_id : traceId,
  };
}

/** Giây phải chờ theo header Retry-After (số giây hoặc ngày giờ HTTP). */
export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds : undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.round((at - Date.now()) / 1000));
}

async function errorCode(response: Response) {
  if (!response.headers.get('Content-Type')?.includes('json')) return undefined;
  const payload = (await response
    .clone()
    .json()
    .catch(() => null)) as Partial<ErrorResponse> | null;
  return payload ?? undefined;
}

async function send(path: string, init?: RequestInit) {
  // Ghi dữ liệu luôn cần mạng: báo ngay bằng thẻ nổi thay vì chờ hết thời gian chờ.
  // Đọc dữ liệu (GET) vẫn đi tiếp để service worker / bản lưu sẵn trả lời được.
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && isOffline()) {
    showNetworkToast('needs-network', featureForApiPath(path));
    throw new ApiError(0, {
      code: OFFLINE_CODE,
      message: 'Bạn đang ngoại tuyến. Tính năng này cần kết nối mạng.',
      field_errors: {},
      trace_id: '',
    });
  }
  let response: Response;
  try {
    response = await rawSend(path, init);
  } catch (error) {
    if (error instanceof ApiError && error.code === REQUEST_TIMEOUT_CODE) {
      // Quá hạn chờ thường là máy chủ đang khởi động lại, không phải đông khách: chỉ tính là
      // một lần không tới được (đủ số lần mới hiện dải "mất kết nối").
      reportUnreachable();
      throw error;
    }
    // Bị hủy chủ động (rời trang, đóng hộp thoại) không phải sự cố máy chủ: giữ nguyên AbortError
    // để nơi gọi (TanStack Query, khung chat) bỏ qua, không hiện thông báo lỗi.
    if (isAbortError(error)) throw error;
    reportUnreachable();
    // fetch ném TypeError khi không tới được máy chủ, kể cả khi navigator.onLine vẫn là true
    // (Wi‑Fi không có Internet, cổng đăng nhập Wi‑Fi công cộng): đổi thành lỗi mạng rõ ràng.
    throw networkError();
  }
  const retryAfter = parseRetryAfter(response.headers.get('Retry-After'));
  if (response.status === 503) {
    const payload = await errorCode(response);
    if (payload?.code === 'MAINTENANCE') {
      reportMaintenance(payload.message);
      return response;
    }
    if (payload?.code === 'OVERLOADED') {
      reportBusy(retryAfter);
      return response;
    }
    // Giọng đọc neural tạm hết: bộ đọc tự chuyển sang giọng của trình duyệt, không báo sự cố.
    if (payload?.code === 'TTS_UNAVAILABLE') return response;
  }
  // Giọng đọc neural bị giới hạn tần suất: cũng chỉ chuyển sang giọng trình duyệt.
  if (response.status === 429 && path.startsWith('/voice/')) return response;
  if (response.status === 429 && !isAuthEndpoint(path)) {
    // Giới hạn riêng từng tính năng (*_RATE_LIMITED) đã có thông báo tại chỗ; 429 chung
    // (từ proxy hay giới hạn tần suất toàn hệ thống) nghĩa là máy chủ đang đông.
    const payload = await errorCode(response);
    if (!payload?.code?.endsWith('_RATE_LIMITED')) {
      reportBusy(retryAfter);
      return response;
    }
  }
  if (GATEWAY_FAILURES.has(response.status)) reportUnreachable();
  else reportReachable();
  return response;
}

async function rawSend(path: string, init?: RequestInit) {
  // Luôn có hạn chờ phản hồi; signal của nơi gọi (TanStack Query, rời trang) vẫn hủy được yêu cầu.
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const forwardAbort = () => controller.abort();
  if (callerSignal?.aborted) forwardAbort();
  else callerSignal?.addEventListener('abort', forwardAbort, { once: true });
  const method = (init?.method ?? 'GET').toUpperCase();
  const timeoutMs = method === 'GET' || method === 'HEAD' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let slow = false;
  const slowTimer = setTimeout(() => {
    slow = true;
    reportSlowStart();
  }, SLOW_HINT_MS);
  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init?.headers,
      },
    });
  } catch (error) {
    if (timedOut) {
      throw new ApiError(504, {
        code: REQUEST_TIMEOUT_CODE,
        message: TIMEOUT_MESSAGE,
        field_errors: {},
        trace_id: '',
      });
    }
    throw error;
  } finally {
    // Chỉ giới hạn thời gian chờ phản hồi đầu tiên; đọc thân phản hồi lớn không bị cắt.
    clearTimeout(timer);
    clearTimeout(slowTimer);
    if (slow) reportSlowEnd();
  }
}

/**
 * 401 do access token hỏng/hết hạn (hoặc không có thân JSON, vd. từ proxy). 401 mang mã nghiệp vụ
 * khác (vd. INVALID_CREDENTIALS khi nhập sai mật khẩu xác nhận) là lỗi bình thường của yêu cầu,
 * không liên quan phiên: không được gia hạn hay đăng xuất vì nó.
 */
async function isSessionFailure(response: Response) {
  const payload = await errorCode(response);
  return !payload?.code || payload.code === 'INVALID_TOKEN';
}

/** Gửi request có xác thực; trả về Response thành công hoặc ném ApiError. */
async function authorized(path: string, init?: RequestInit): Promise<Response> {
  const sentWith = accessToken;
  let response = await send(path, init);

  // Access token hết hạn (15 phút): gia hạn một lần bằng refresh token rồi gửi lại.
  if (
    response.status === 401 &&
    sentWith &&
    accessToken &&
    sessionHandlers &&
    !isAuthEndpoint(path) &&
    (await isSessionFailure(response))
  ) {
    // Yêu cầu khác đã gia hạn xong trong lúc yêu cầu này bay: chỉ cần gửi lại với token mới, không
    // xoay refresh token thêm lần nữa. Nếu không, refresh() ném lỗi khi không gia hạn được vì
    // mạng/máy chủ (không phải máy chủ từ chối phiên): lỗi đó đi thẳng ra ngoài, không đăng xuất.
    const refreshed = accessToken !== sentWith || (await sessionHandlers.refresh());
    if (refreshed) {
      response = await send(path, init);
    }
    if ((!refreshed || response.status === 401) && (await isSessionFailure(response))) {
      sessionHandlers.expired();
    }
  }

  if (!response.ok) {
    const error = new ApiError(response.status, await readErrorPayload(response));
    error.retryAfter = parseRetryAfter(response.headers.get('Retry-After'));
    throw error;
  }
  return response;
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authorized(path, init);
  if (response.status === 204) {
    return undefined as T;
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
    // Mất mạng khi đang tải thân phản hồi.
    throw networkError();
  }
  if (!text.trim()) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    // 200 nhưng là trang HTML (proxy/CDN trả nhầm trang ứng dụng, cổng Wi‑Fi chèn trang đăng nhập).
    throw new ApiError(response.status, {
      code: 'INVALID_RESPONSE',
      message: BAD_RESPONSE_MESSAGE,
      field_errors: {},
      trace_id: response.headers.get('X-Request-ID') ?? '',
    });
  }
}

/** Request trả về luồng (SSE): nơi gọi tự đọc `response.body`. */
export function apiStream(path: string, init?: RequestInit): Promise<Response> {
  return authorized(path, init);
}

export function apiPost<T>(path: string, payload?: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: 'POST',
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

export function apiPatch<T>(path: string, payload?: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: 'PATCH',
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

export function apiPut<T>(path: string, payload?: unknown): Promise<T> {
  return apiRequest<T>(path, {
    method: 'PUT',
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

export function apiDelete<T = void>(path: string): Promise<T> {
  return apiRequest<T>(path, { method: 'DELETE' });
}

/** Tạo URL ảnh từ đường dẫn tương đối của API. */
export function apiUrl(path: string | null | undefined) {
  if (!path) return undefined;
  if (/^(https?:|data:|blob:)/.test(path)) return path;
  return `${API_BASE_URL}${path}`;
}
