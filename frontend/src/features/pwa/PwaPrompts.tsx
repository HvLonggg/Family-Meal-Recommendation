import { useCallback, useEffect, useRef, useState } from 'react';

import { useI18n } from '@/features/i18n/I18nContext';
import { promptInstall, useInstallState } from '@/features/pwa/installPrompt';
import {
  activateUpdate,
  installDismissedRecently,
  isIosSafari,
  isStandalone,
  registerAppWorker,
  rememberInstallDismissed,
} from '@/features/pwa/pwa';
import '@/styles/mobile.css';
import { beginUpdate, cancelUpdate, finishUpdate } from './updateState';

// Chuỗi riêng của khối PWA (không đụng từ điển chung đang được nhóm khác sửa).
const TEXT = {
  vi: {
    updateTitle: 'Đã có phiên bản mới',
    update:
      'Cập nhật để dùng cải tiến và bản sửa lỗi mới nhất. Chỉ mất vài giây, dữ liệu của bạn vẫn được giữ.',
    updateCooking: 'Bạn có thể cập nhật sau khi nấu xong để không bị gián đoạn.',
    updateCta: 'Cập nhật ngay',
    updating: 'Đang cập nhật…',
    updatingHint: 'Vui lòng không tắt ứng dụng. Bếp Việt sẽ tự mở lại khi xong.',
    stages: ['Đang kiểm tra bản mới', 'Đang tải bản mới', 'Đang cài đặt', 'Hoàn tất, đang mở lại'],
    installTitle: 'Cài Bếp Việt lên điện thoại',
    installBody: 'Mở nhanh từ màn hình chính, dùng như ứng dụng.',
    installCta: 'Cài ứng dụng',
    iosBody: 'Trong Safari, chạm nút Chia sẻ rồi chọn "Thêm vào MH chính".',
    later: 'Để sau',
    close: 'Đóng',
  },
  en: {
    updateTitle: 'A new version is available',
    update:
      'Update to get the latest improvements and fixes. It takes a few seconds and your data is kept.',
    updateCooking: 'You can update after you finish cooking so nothing is interrupted.',
    updateCta: 'Update now',
    updating: 'Updating…',
    updatingHint: 'Please keep the app open. Bep Viet reopens automatically when done.',
    stages: [
      'Checking the new version',
      'Downloading the new version',
      'Installing',
      'Done, reopening',
    ],
    installTitle: 'Install Bep Viet on your phone',
    installBody: 'Open it from your home screen like an app.',
    installCta: 'Install app',
    iosBody: 'In Safari, tap Share, then "Add to Home Screen".',
    later: 'Later',
    close: 'Close',
  },
} as const;

type InstallMode = 'none' | 'android' | 'ios';
type PendingUpdate = { worker: ServiceWorker | null };

const VERSION_CHECK_MS = 15 * 60_000;
// Quay lại tab/ứng dụng liên tục (đổi app trên điện thoại) không được gọi version.json dồn dập.
const VERSION_CHECK_MIN_GAP_MS = 60_000;
const UPDATE_SNOOZE_MS = 60 * 60_000;
const INSTALL_DELAY_MS = 15_000;
const RESULT_AUTO_CLOSE_MS = 3000;
const UPDATE_SNOOZE_KEY = 'bep-viet.update-snoozed-until';

// Trang xác thực, pháp lý, chế độ nấu và quản trị: không chen lời mời cài vào luồng chính.
const QUIET_INSTALL_PATH =
  /^\/(login|register|forgot-password|reset-password|oauth-callback|terms|privacy|cook|admin)(\/|$)/;

/** Đường dẫn hiện tại; khối này nằm ngoài Router nên tự theo dõi khi đang cần. */
function useCurrentPath(active: boolean) {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    if (!active) return undefined;
    const sync = () => setPath(window.location.pathname);
    sync();
    // SPA đổi trang bằng pushState (không phát sự kiện), nên dò nhẹ theo chu kỳ.
    const timer = window.setInterval(sync, 500);
    window.addEventListener('popstate', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('popstate', sync);
    };
  }, [active]);
  return path;
}

function updateSnoozed() {
  try {
    return Number(sessionStorage.getItem(UPDATE_SNOOZE_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

/**
 * Hỏi máy chủ mã build mới nhất; true nếu khác bản đang chạy. Mất mạng, lỗi, quá hạn hoặc nội dung
 * không phải JSON (ví dụ index.html do rewrite của SPA) đều coi là "chưa có bản mới".
 */
async function newerBuildAvailable() {
  if (navigator.onLine === false) return false;
  try {
    const response = await fetch('/version.json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { build?: unknown } | null;
    const build = data?.build;
    return typeof build === 'string' && build !== '' && build !== __APP_BUILD__;
  } catch {
    return false;
  }
}

export function PwaPrompts() {
  const { language } = useI18n();
  const text = TEXT[language === 'en' ? 'en' : 'vi'];
  const [pending, setPending] = useState<PendingUpdate | null>(null);
  const [hidden, setHidden] = useState(updateSnoozed);
  const [updating, setUpdating] = useState(false);
  const [progress, setProgress] = useState(10);
  const [result, setResult] = useState<'success' | 'failed' | null>(null);
  const checkedResult = useRef(false);
  useEffect(() => {
    if (checkedResult.current) return;
    checkedResult.current = true;
    setResult(finishUpdate(__APP_BUILD__));
  }, []);
  // Báo cập nhật thành công chỉ hiện thoáng qua: tự đóng sau 3 giây nếu người dùng không bấm Đóng.
  useEffect(() => {
    if (result !== 'success') return undefined;
    const timer = window.setTimeout(() => setResult(null), RESULT_AUTO_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [result]);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const onWorkerUpdate = useCallback((worker: ServiceWorker) => {
    void newerBuildAvailable().then((available) => {
      if (available) setPending({ worker });
    });
  }, []);
  // Sự kiện cài đặt được bắt sớm ở main.tsx và dùng chung với nút "Tải ứng dụng".
  const { deferred, installed } = useInstallState();
  const [iosHint, setIosHint] = useState(false);
  const [installClosed, setInstallClosed] = useState(false);
  const installMode: InstallMode =
    installed || installClosed || isStandalone() || installDismissedRecently()
      ? 'none'
      : deferred
        ? 'android'
        : iosHint
          ? 'ios'
          : 'none';
  // Chỉ mời cài sau khi người dùng đã xem trang một lúc, không chặn ngay lần đầu mở.
  const [installReady, setInstallReady] = useState(false);
  const currentPath = useCurrentPath(installMode !== 'none');

  useEffect(() => {
    // Dev server không dùng SW để tránh cache nhầm mã đang sửa.
    if (!import.meta.env.PROD) return undefined;
    void registerAppWorker(onWorkerUpdate).then((registration) => {
      registrationRef.current = registration;
    });
    // Tab mở lâu vẫn biết có bản mới: kiểm tra định kỳ và mỗi khi người dùng quay lại tab.
    let lastCheck = 0;
    const check = async () => {
      const now = Date.now();
      if (document.hidden || now - lastCheck < VERSION_CHECK_MIN_GAP_MS) return;
      lastCheck = now;
      if (!(await newerBuildAvailable())) return;
      await registrationRef.current?.update().catch(() => undefined);
      const waiting = registrationRef.current?.waiting ?? null;
      setPending((current) => current ?? { worker: waiting });
    };
    const timer = window.setInterval(() => void check(), VERSION_CHECK_MS);
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [onWorkerUpdate]);

  // "Để sau" chỉ hoãn một giờ rồi nhắc lại, không bỏ qua bản sửa lỗi mãi mãi.
  useEffect(() => {
    if (!hidden) return undefined;
    const timer = window.setTimeout(() => setHidden(false), UPDATE_SNOOZE_MS);
    return () => window.clearTimeout(timer);
  }, [hidden]);

  const snoozeUpdate = () => {
    try {
      sessionStorage.setItem(UPDATE_SNOOZE_KEY, String(Date.now() + UPDATE_SNOOZE_MS));
    } catch {
      // Bộ nhớ phiên có thể bị chặn; vẫn ẩn trong lần mở này.
    }
    setHidden(true);
  };

  const applyUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    setResult(null);
    setProgress(10);
    try {
      if (!(await newerBuildAvailable())) throw new Error('Build unavailable');
      beginUpdate(__APP_BUILD__);
      setProgress(35);
      // SW mới có thể vẫn đang cài (vừa gọi update()): activateUpdate chờ nó hoặc báo lỗi nếu hỏng.
      const registration = registrationRef.current;
      const worker = registration?.waiting ?? registration?.installing ?? pending?.worker;
      if (worker && worker.state !== 'activated') await activateUpdate(worker);
      setProgress(65);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
      setProgress(100);
      // Cho thanh tiến trình kịp chạy tới 100% rồi mới tải lại bản mới.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      window.location.reload();
    } catch {
      cancelUpdate();
      setUpdating(false);
      setResult('failed');
    }
  };

  useEffect(() => {
    if (isStandalone() || installDismissedRecently()) return undefined;
    const readyTimer = window.setTimeout(() => setInstallReady(true), INSTALL_DELAY_MS);
    let iosTimer: number | undefined;
    if (isIosSafari(navigator.userAgent, navigator.maxTouchPoints)) {
      // Đợi người dùng xem trang một lúc rồi mới gợi ý.
      iosTimer = window.setTimeout(() => setIosHint(true), 20_000);
    }
    return () => {
      window.clearTimeout(iosTimer);
      window.clearTimeout(readyTimer);
    };
  }, []);

  const dismissInstall = () => {
    rememberInstallDismissed();
    setInstallClosed(true);
  };

  const install = async () => {
    const outcome = await promptInstall();
    if (outcome === 'dismissed') rememberInstallDismissed();
    setInstallClosed(true);
  };

  if (updating) {
    const stage = progress >= 100 ? 3 : progress >= 65 ? 2 : progress >= 35 ? 1 : 0;
    return (
      <div className="pwa-dialog-backdrop">
        <div
          aria-labelledby="pwa-update-title"
          aria-modal="true"
          className="pwa-dialog"
          role="dialog"
        >
          <img alt="" className="pwa-dialog__logo" src="/images/brand/bep-viet-logo.png" />
          <h2 id="pwa-update-title">{text.updating}</h2>
          <div
            aria-label={text.updating}
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={progress}
            className="pwa-progress"
            role="progressbar"
          >
            <span className="pwa-progress__fill" style={{ width: `${progress}%` }} />
          </div>
          <p className="pwa-progress__label" aria-live="polite">
            <span>{text.stages[stage]}</span>
            <strong>{progress}%</strong>
          </p>
          <p className="pwa-dialog__hint">{text.updatingHint}</p>
        </div>
      </div>
    );
  }

  if (result) {
    const success = result === 'success';
    return (
      <div className="pwa-dialog-backdrop" onClick={() => setResult(null)}>
        <div
          aria-labelledby="pwa-result-title"
          aria-modal="true"
          className="pwa-dialog pwa-dialog--result"
          onClick={(event) => event.stopPropagation()}
          role={success ? 'dialog' : 'alertdialog'}
        >
          <img alt="" className="pwa-dialog__logo" src="/images/brand/bep-viet-logo.png" />
          <h2 id="pwa-result-title">
            {success
              ? language === 'en'
                ? 'App updated successfully'
                : 'Ứng dụng đã cập nhật'
              : language === 'en'
                ? 'Update unsuccessful. Please try again.'
                : 'Chưa cập nhật được. Vui lòng thử lại.'}
          </h2>
          <div className="pwa-dialog__actions">
            <button autoFocus className="pwa-btn" onClick={() => setResult(null)} type="button">
              {text.close}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (pending && !hidden) {
    const cooking = window.location.pathname.startsWith('/cook');
    return (
      <div className="pwa-dialog-backdrop">
        <div
          aria-describedby="pwa-update-text"
          aria-labelledby="pwa-update-title"
          aria-modal="true"
          className="pwa-dialog"
          role="dialog"
        >
          <img alt="" className="pwa-dialog__logo" src="/images/brand/bep-viet-logo.png" />
          <h2 id="pwa-update-title">{text.updateTitle}</h2>
          <p className="pwa-dialog__text" id="pwa-update-text">
            {cooking ? text.updateCooking : text.update}
          </p>
          <div className="pwa-dialog__actions">
            <button className="pwa-btn pwa-btn--ghost" onClick={snoozeUpdate} type="button">
              {text.later}
            </button>
            <button autoFocus className="pwa-btn" onClick={() => void applyUpdate()} type="button">
              {text.updateCta}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (installMode === 'none' || !installReady || QUIET_INSTALL_PATH.test(currentPath)) return null;
  return (
    <aside aria-label={text.installTitle} className="pwa-toast pwa-toast--install">
      <img
        alt=""
        className="pwa-toast__icon"
        height={44}
        src="/icons/apple-touch-icon.png"
        width={44}
      />
      <div className="pwa-toast__body">
        <p className="pwa-toast__title">{text.installTitle}</p>
        <p className="pwa-toast__text">{installMode === 'ios' ? text.iosBody : text.installBody}</p>
        <div className="pwa-toast__actions">
          <button className="pwa-btn pwa-btn--ghost" onClick={dismissInstall} type="button">
            {installMode === 'ios' ? text.close : text.later}
          </button>
          {installMode === 'android' && (
            <button className="pwa-btn" onClick={() => void install()} type="button">
              {text.installCta}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
