/**
 * Thông báo mạng kiểu ứng dụng di động: một thẻ nổi giữa màn hình, tự ẩn sau 3 giây.
 * - offline: vừa mất mạng.
 * - online: có mạng trở lại.
 * - needs-network: người dùng mở một tính năng bắt buộc có mạng khi đang ngoại tuyến.
 *
 * Danh sách tính năng cần mạng được khai báo tập trung ở đây (ONLINE_ROUTES, featureForApiPath)
 * để giao diện và lớp gọi API dùng chung một quy định.
 */
import { useSyncExternalStore } from 'react';

export type OnlineFeature =
  | 'assistant'
  | 'account'
  | 'favorites'
  | 'planner'
  | 'submit'
  | 'stories'
  | 'contact'
  | 'admin'
  | 'generic';

/** `save-failed`: thao tác ghi dữ liệu (lưu món, đánh dấu đã nấu…) không tới được máy chủ. */
export type NetworkToastKind = 'offline' | 'online' | 'needs-network' | 'save-failed';

export interface NetworkToast {
  id: number;
  kind: NetworkToastKind;
  feature?: OnlineFeature;
}

export const NETWORK_TOAST_MS = 3_000;
/** Mạng chập chờn (mất rồi có lại ngay): chờ chừng này mới báo, tránh nháy liên tục. */
export const CONNECTIVITY_DEBOUNCE_MS = 1_500;

/**
 * Trang chỉ hoạt động khi có mạng (đăng nhập, tài khoản, quản trị, gửi bài…).
 * Không có trong danh sách: kho món, chi tiết món đã xem, tìm kiếm, quay mâm cơm, bài viết đã xem —
 * những phần này đọc được từ bản lưu sẵn khi ngoại tuyến.
 */
export const ONLINE_ROUTES: ReadonlyArray<{ prefix: string; feature: OnlineFeature }> = [
  { prefix: '/login', feature: 'account' },
  { prefix: '/register', feature: 'account' },
  { prefix: '/forgot-password', feature: 'account' },
  { prefix: '/reset-password', feature: 'account' },
  { prefix: '/oauth-callback', feature: 'account' },
  { prefix: '/account', feature: 'account' },
  { prefix: '/favorites', feature: 'favorites' },
  { prefix: '/submit-recipe', feature: 'submit' },
  { prefix: '/stories', feature: 'stories' },
  { prefix: '/contact', feature: 'contact' },
  { prefix: '/admin', feature: 'admin' },
];

export function featureForPath(pathname: string): OnlineFeature | null {
  const match = ONLINE_ROUTES.find(
    ({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  return match ? match.feature : null;
}

/** Ghi dữ liệu lên máy chủ (POST/PATCH/PUT/DELETE) luôn cần mạng; chọn tên tính năng theo đường dẫn API. */
export function featureForApiPath(path: string): OnlineFeature {
  if (path.startsWith('/assistant')) return 'assistant';
  if (path.startsWith('/auth') || path.startsWith('/account') || path.startsWith('/me'))
    return 'account';
  if (path.startsWith('/favorites') || path.startsWith('/saved-meals')) return 'favorites';
  if (path.startsWith('/cooking')) return 'planner';
  if (path.startsWith('/submissions')) return 'submit';
  if (path.startsWith('/articles') || path.startsWith('/stories')) return 'stories';
  if (path.startsWith('/support') || path.startsWith('/contact')) return 'contact';
  if (path.startsWith('/admin')) return 'admin';
  return 'generic';
}

let current: NetworkToast | null = null;
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

export function showNetworkToast(kind: NetworkToastKind, feature?: OnlineFeature) {
  current = { id: nextId++, kind, ...(feature ? { feature } : {}) };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    current = null;
    timer = undefined;
    emit();
  }, NETWORK_TOAST_MS);
  emit();
}

export function dismissNetworkToast() {
  if (timer) clearTimeout(timer);
  timer = undefined;
  current = null;
  emit();
}

let connectivityTimer: ReturnType<typeof setTimeout> | undefined;
let offlineAnnounced = false;

/**
 * Sự kiện online/offline của trình duyệt. Chỉ báo khi trạng thái giữ nguyên quá
 * CONNECTIVITY_DEBOUNCE_MS; "đã kết nối lại" chỉ hiện sau khi đã báo ngoại tuyến.
 */
export function reportConnectivityChange(online: boolean) {
  if (connectivityTimer) clearTimeout(connectivityTimer);
  connectivityTimer = setTimeout(() => {
    connectivityTimer = undefined;
    if (online === !isOffline() && online === offlineAnnounced) {
      offlineAnnounced = !online;
      showNetworkToast(online ? 'online' : 'offline');
    }
  }, CONNECTIVITY_DEBOUNCE_MS);
}

/** Mở ứng dụng khi đang ngoại tuyến: báo ngay, không chờ. */
export function announceOfflineNow() {
  offlineAnnounced = true;
  showNetworkToast('offline');
}

export function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Trả về false (và hiện thông báo) nếu tính năng cần mạng mà thiết bị đang ngoại tuyến. */
export function requireOnline(feature: OnlineFeature): boolean {
  if (!isOffline()) return true;
  showNetworkToast('needs-network', feature);
  return false;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => current;

export function useNetworkToast() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetNetworkToastForTest() {
  if (connectivityTimer) clearTimeout(connectivityTimer);
  connectivityTimer = undefined;
  offlineAnnounced = false;
  dismissNetworkToast();
}
