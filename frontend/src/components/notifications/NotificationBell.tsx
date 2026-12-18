import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { AppIcon, type IconName } from '@/components/common/AppIcon';
import './notifications.css';
import { useAuth } from '@/features/auth/AuthContext';
import { useI18n } from '@/features/i18n/I18nContext';
import {
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notificationsQueryKey,
  relativeTime,
  safeInternalPath,
  type AppNotification,
  type NotificationKind,
} from '@/features/notifications/notificationsApi';

const KIND_ICON: Record<NotificationKind, IconName> = {
  meal_reminder: 'plate',
  weekly_plan: 'calendar',
  announcement: 'sparkles',
};

/** Chuông thông báo trên thanh đầu trang: nhắc bữa, nhắc kế hoạch tuần, tin mới. */
export function NotificationBell({ className = '' }: { className?: string }) {
  const { user } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const key = notificationsQueryKey(user?.id);
  const inbox = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getNotifications(signal),
    enabled: Boolean(user),
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });

  // Service worker báo có thông báo đẩy mới: tải lại hộp thư ngay.
  useEffect(() => {
    const worker = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!worker || !user) return;
    const onMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'notification-received') {
        void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      }
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, [queryClient, user]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : true) {
        if (event instanceof PointerEvent && rootRef.current?.contains(event.target as Node)) {
          return;
        }
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['notifications'] });
  const readOne = useMutation({ mutationFn: markNotificationRead, onSettled: refresh });
  const readAll = useMutation({ mutationFn: markAllNotificationsRead, onSettled: refresh });

  if (!user) return null;
  const unread = inbox.data?.unread ?? 0;
  const items = inbox.data?.data ?? [];

  const openItem = (item: AppNotification) => {
    if (!item.read_at) readOne.mutate(item.id);
    setOpen(false);
    void navigate(safeInternalPath(item.url));
  };

  return (
    <div className={`notification-bell ${className}`.trim()} ref={rootRef}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label={unread ? t('Thông báo, {count} chưa đọc', { count: unread }) : t('Thông báo')}
        className="notification-bell__button"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <AppIcon name="bell" size={20} />
        {unread ? (
          <span aria-hidden="true" className="notification-bell__count">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <section aria-label={t('Thông báo')} className="notification-panel" id={panelId}>
          <header className="notification-panel__head">
            <strong>{t('Thông báo')}</strong>
            {unread ? (
              <button onClick={() => readAll.mutate()} type="button">
                {t('Đánh dấu đã đọc')}
              </button>
            ) : null}
          </header>
          {inbox.isLoading ? (
            <p className="notification-panel__empty">{t('Đang tải…')}</p>
          ) : items.length === 0 ? (
            <p className="notification-panel__empty">
              {t('Chưa có thông báo nào. Bếp Việt sẽ nhắc bạn trước mỗi bữa trong kế hoạch.')}
            </p>
          ) : (
            <ul className="notification-panel__list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    className={`notification-item${item.read_at ? '' : ' is-unread'}`}
                    onClick={() => openItem(item)}
                    type="button"
                  >
                    <span aria-hidden="true" className="notification-item__icon">
                      <AppIcon name={KIND_ICON[item.kind] ?? 'bell'} size={16} />
                    </span>
                    <span className="notification-item__text">
                      <strong>{item.title}</strong>
                      <span>{item.body}</span>
                      <small>{relativeTime(item.created_at)}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
