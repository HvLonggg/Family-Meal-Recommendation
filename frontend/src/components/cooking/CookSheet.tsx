import { useEffect, useId, useRef, type ReactNode } from 'react';

import { AppIcon } from '@/components/common/AppIcon';
import { useI18n } from '@/features/i18n/I18nContext';

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])';

export type SheetTab<T extends string> = { id: T; label: string };

interface CookSheetProps<T extends string> {
  open: boolean;
  title: string;
  tabs: SheetTab<T>[];
  tab: T;
  onTab: (tab: T) => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Ngăn kéo dưới (bottom sheet) chứa các thao tác phụ của chế độ nấu: nguyên liệu, các bước,
 * hẹn giờ và giọng nói. Modal: Esc/bấm nền để đóng, Tab giữ trong ngăn, đóng thì trả focus về
 * nút đã mở.
 */
export function CookSheet<T extends string>({
  children,
  onClose,
  onTab,
  open,
  tab,
  tabs,
  title,
}: CookSheetProps<T>) {
  const { t } = useI18n();
  const id = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    tabRefs.current.get(tab)?.focus();
    return () => previous?.focus?.();
    // Chỉ khi mở/đóng; đổi tab không kéo focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;
  const titleId = `${id}-title`;
  const panelId = `${id}-panel`;

  const moveTab = (offset: number) => {
    const index = tabs.findIndex((item) => item.id === tab);
    const next = tabs[(index + offset + tabs.length) % tabs.length]!;
    onTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  };

  return (
    <div
      className="cook-sheet__backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        className="cook-sheet"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key !== 'Tab' || !sheetRef.current) return;
          const items = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
          const first = items[0];
          const last = items.at(-1);
          if (!first || !last) return;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
        ref={sheetRef}
        role="dialog"
      >
        <span aria-hidden="true" className="cook-sheet__grip" />
        <header className="cook-sheet__head">
          <h2 id={titleId}>{title}</h2>
          <button
            aria-label={t('Đóng')}
            className="cook-icon-button"
            onClick={onClose}
            type="button"
          >
            <AppIcon name="close" size={20} />
          </button>
        </header>
        <div aria-label={title} className="cook-sheet__tabs" role="tablist">
          {tabs.map((item) => (
            <button
              aria-controls={panelId}
              aria-selected={item.id === tab}
              className="cook-sheet__tab"
              key={item.id}
              onClick={() => onTab(item.id)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                  event.preventDefault();
                  moveTab(1);
                } else if (event.key === 'ArrowLeft') {
                  event.preventDefault();
                  moveTab(-1);
                }
              }}
              ref={(node) => {
                if (node) tabRefs.current.set(item.id, node);
                else tabRefs.current.delete(item.id);
              }}
              role="tab"
              tabIndex={item.id === tab ? 0 : -1}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          aria-label={tabs.find((item) => item.id === tab)?.label}
          className="cook-sheet__body"
          id={panelId}
          role="tabpanel"
        >
          {children}
        </div>
      </div>
    </div>
  );
}
