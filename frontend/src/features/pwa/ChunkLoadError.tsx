import { useI18n } from '@/features/i18n/I18nContext';

// Chuỗi riêng (như PwaPrompts/NetworkToast): luôn hiển thị được kể cả khi chưa tải bản dịch.
const TEXT = {
  vi: {
    title: 'Chưa tải được trang này',
    body: 'Bếp Việt vừa có bản mới hoặc kết nối mạng đang chập chờn. Hãy tải lại để tiếp tục.',
    retry: 'Tải lại',
  },
  en: {
    title: 'This page could not be loaded',
    body: 'Bep Viet was just updated or your connection is unstable. Reload to continue.',
    retry: 'Reload',
  },
} as const;

/** Hiện thay cho trang tải chậm (lazy) khi tệp mã của trang không tải được, tránh màn hình trắng. */
export function ChunkLoadError() {
  const { language } = useI18n();
  const text = TEXT[language === 'en' ? 'en' : 'vi'];
  return (
    <section className="section" role="alert">
      <div className="container empty-page">
        <h1>{text.title}</h1>
        <p>{text.body}</p>
        <button
          className="button button--primary"
          onClick={() => window.location.reload()}
          type="button"
        >
          {text.retry}
        </button>
      </div>
    </section>
  );
}
