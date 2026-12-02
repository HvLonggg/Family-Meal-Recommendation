import { useEffect } from 'react';

import { useI18n } from '@/features/i18n/I18nContext';
import {
  announceOfflineNow,
  dismissNetworkToast,
  featureForPath,
  isOffline,
  reportConnectivityChange,
  requireOnline,
  showNetworkToast,
  useNetworkToast,
  type OnlineFeature,
} from '@/features/system/networkToastStore';
import '@/features/system/network-toast.css';

// Chuỗi riêng (giống khối trạng thái hệ thống) để luôn hiển thị được kể cả khi chưa tải bản dịch.
const TEXT = {
  vi: {
    offlineTitle: 'Bạn đang ngoại tuyến',
    offlineBody: 'Món đã xem vẫn mở được. Tính năng cần mạng sẽ dùng lại khi có kết nối.',
    offlineSendBody: 'Tin nhắn chưa được gửi. Hãy kết nối mạng rồi gửi lại.',
    onlineTitle: 'Đã kết nối lại',
    onlineBody: 'Mọi tính năng đã sẵn sàng.',
    needsTitle: '{feature} cần kết nối mạng',
    needsBody: 'Hãy bật Wi‑Fi hoặc dữ liệu di động rồi thử lại.',
    failedTitle: '{feature} chưa thành công',
    failedBody: 'Chưa kết nối được máy chủ. Hãy kiểm tra mạng rồi thử lại.',
    close: 'Đóng thông báo',
    features: {
      assistant: 'Hỏi Chú Rồng',
      account: 'Tài khoản',
      favorites: 'Lưu món',
      planner: 'Kế hoạch bữa ăn',
      submit: 'Gửi công thức',
      stories: 'Bài viết',
      contact: 'Liên hệ hỗ trợ',
      admin: 'Trang quản trị',
      generic: 'Tính năng này',
    },
  },
  en: {
    offlineTitle: 'You are offline',
    offlineBody: 'Dishes you have viewed still open. Online features return when you reconnect.',
    offlineSendBody: 'Your message was not sent. Reconnect and send it again.',
    onlineTitle: 'Back online',
    onlineBody: 'Everything is available again.',
    needsTitle: '{feature} needs a connection',
    needsBody: 'Turn on Wi‑Fi or mobile data and try again.',
    failedTitle: '{feature} did not go through',
    failedBody: 'Could not reach the server. Check your connection and try again.',
    close: 'Close notice',
    features: {
      assistant: 'Ask the Dragon',
      account: 'Your account',
      favorites: 'Saving dishes',
      planner: 'Meal planning',
      submit: 'Recipe submission',
      stories: 'Stories',
      contact: 'Support',
      admin: 'Admin',
      generic: 'This feature',
    },
  },
} as const;

/** Chặn mở trang cần mạng khi ngoại tuyến: ở lại trang hiện tại và hiện thông báo. */
function useOnlineRouteGuard() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!isOffline() || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      if (anchor.origin !== window.location.origin) return;
      const feature = featureForPath(anchor.pathname);
      if (!feature) return;
      event.preventDefault();
      event.stopPropagation();
      requireOnline(feature);
    };
    // Pha bắt (capture) để chạy trước điều hướng của React Router.
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
}

/** Mở thẳng một trang cần mạng khi ngoại tuyến (tải trang, nút quay lại): báo một lần.
 * Khối này nằm ngoài router nên đọc địa chỉ trực tiếp từ window.location. */
function useOnlineRouteNotice() {
  useEffect(() => {
    const check = () => {
      const feature = featureForPath(window.location.pathname);
      if (feature && isOffline()) showNetworkToast('needs-network', feature);
    };
    check();
    window.addEventListener('popstate', check);
    return () => window.removeEventListener('popstate', check);
  }, []);
}

export function NetworkToast() {
  const { language } = useI18n();
  const text = TEXT[language === 'en' ? 'en' : 'vi'];
  const toast = useNetworkToast();
  useOnlineRouteGuard();

  useEffect(() => {
    // Mạng chập chờn không làm thông báo nháy liên tục: chỉ báo khi trạng thái đã ổn định.
    const onOffline = () => reportConnectivityChange(false);
    const onOnline = () => reportConnectivityChange(true);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (isOffline()) announceOfflineNow();
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);
  // Sau thông báo ngoại tuyến lúc mở app: nếu đang ở trang cần mạng thì báo rõ tính năng.
  useOnlineRouteNotice();

  if (!toast) return null;

  const feature: OnlineFeature = toast.feature ?? 'generic';
  const title =
    toast.kind === 'offline'
      ? text.offlineTitle
      : toast.kind === 'online'
        ? text.onlineTitle
        : (toast.kind === 'save-failed' ? text.failedTitle : text.needsTitle).replace(
            '{feature}',
            text.features[feature],
          );
  const body =
    toast.kind === 'offline'
      ? toast.feature === 'assistant'
        ? text.offlineSendBody
        : text.offlineBody
      : toast.kind === 'online'
        ? text.onlineBody
        : toast.kind === 'save-failed'
          ? text.failedBody
          : text.needsBody;

  return (
    <div className="network-toast-layer">
      <div
        aria-live="polite"
        className={`network-toast network-toast--${toast.kind}`}
        key={toast.id}
        role="status"
      >
        <span aria-hidden="true" className="network-toast__icon">
          {toast.kind === 'online' ? (
            <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
              <path
                d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
              />
              <circle cx="12" cy="19.5" fill="currentColor" r="1.5" />
            </svg>
          ) : (
            <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
              <path
                d="M2 9a15 15 0 0 1 6.2-3.6M22 9a15 15 0 0 0-9.6-4M5.5 12.5a10 10 0 0 1 4-2.3M18.5 12.5a10 10 0 0 0-2.4-1.6M9 16a5 5 0 0 1 6 0M3 3l18 18"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
              />
              <circle cx="12" cy="19.5" fill="currentColor" r="1.5" />
            </svg>
          )}
        </span>
        <div className="network-toast__text">
          <strong>{title}</strong>
          <span>{body}</span>
        </div>
        <button
          aria-label={text.close}
          className="network-toast__close"
          onClick={dismissNetworkToast}
          type="button"
        >
          ×
        </button>
      </div>
    </div>
  );
}
