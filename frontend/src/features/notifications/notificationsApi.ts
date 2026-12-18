import { apiPost, apiRequest } from '@/lib/api/client';

export type NotificationKind = 'meal_reminder' | 'weekly_plan' | 'announcement';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  url: string;
  created_at: string;
  read_at: string | null;
}

export interface NotificationInbox {
  data: AppNotification[];
  unread: number;
}

export const notificationsQueryKey = (userId: string | undefined) =>
  ['notifications', userId] as const;

export function getNotifications(signal?: AbortSignal) {
  return apiRequest<NotificationInbox>('/notifications?limit=30', { signal });
}

export function markNotificationRead(id: string) {
  return apiPost<void>(`/notifications/${encodeURIComponent(id)}/read`);
}

export function markAllNotificationsRead() {
  return apiPost<void>('/notifications/read-all');
}

/** Chỉ mở đường dẫn nội bộ của ứng dụng (dữ liệu từ máy chủ, phòng khi bị chèn link ngoài). */
export function safeInternalPath(url: string) {
  return url.startsWith('/') && !url.startsWith('//') && !url.includes('\\') ? url : '/';
}

/** "5 phút trước", "Hôm qua", "18/12". */
export function relativeTime(iso: string, now = Date.now()) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'Vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  if (hours < 48) return 'Hôm qua';
  const date = new Date(at);
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
}
