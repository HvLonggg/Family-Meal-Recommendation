import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { AppIcon } from '@/components/common/AppIcon';
import { CatalogSkeletonCarousel } from '@/components/recipes/CatalogGate';
import { useI18n } from '@/features/i18n/I18nContext';
import { useRecipeCatalogReady } from '@/features/i18n/recipeContent';

type ShowcaseCarouselProps<Item> = {
  bleed?: boolean;
  getKey: (item: Item) => string;
  items: Item[];
  label: string;
  renderItem: (item: Item) => ReactNode;
};

/** Băng chuyền món; trong lúc kho món còn tải thì hiện thẻ giữ chỗ thay cho vài món đóng gói sẵn. */
export function ShowcaseCarousel<Item>(props: ShowcaseCarouselProps<Item>) {
  const ready = useRecipeCatalogReady();
  return ready ? (
    <LoadedShowcaseCarousel {...props} />
  ) : (
    <CatalogSkeletonCarousel bleed={props.bleed} />
  );
}

type Direction = 'next' | 'previous';

const CARD_GAP = 22;
const AUTO_SPEED = 40;
// Bấm mũi tên/vuốt: trượt một thẻ trong ~0,5 giây (đoạn còn lại ngắn thì nhanh hơn, tối thiểu MANUAL_MIN_DURATION).
const MANUAL_DURATION = 520;
const MANUAL_MIN_DURATION = 280;
// Bấm liên tiếp lúc đang trượt thì xếp hàng (tối đa vài lần) thay vì bỏ qua.
const MAX_QUEUED_MOVES = 3;
const SWIPE_THRESHOLD = 55;
// Rê chuột lướt qua thì băng chuyền vẫn chạy; giữ chuột yên trên thẻ khoảng 3 giây mới dừng lại để đọc.
const HOVER_PAUSE_DELAY = 3000;
// Kéo sang phải chưa có thẻ trước được dựng sẵn nên chỉ nhích nhẹ (cảm giác đàn hồi).
const PREVIOUS_DRAG_RESISTANCE = 0.35;

function visibleCardsForWidth(width: number) {
  if (width < 680) return 1;
  if (width < 960) return 2;
  return 3;
}

function slideStep(width: number, visibleCount: number) {
  return (width + CARD_GAP) / visibleCount;
}

function modulo(value: number, length: number) {
  return ((value % length) + length) % length;
}

function LoadedShowcaseCarousel<Item>({
  bleed = false,
  getKey,
  items,
  label,
  renderItem,
}: ShowcaseCarouselProps<Item>) {
  const { t } = useI18n();
  const initialWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const [visibleCount, setVisibleCount] = useState(() => visibleCardsForWidth(initialWidth));
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isInView, setIsInView] = useState(
    () => typeof window === 'undefined' || typeof IntersectionObserver === 'undefined',
  );
  const [pausedForFocus, setPausedForFocus] = useState(false);
  // Dừng khi người dùng giữ chuột trên băng chuyền (sau HOVER_PAUSE_DELAY) hoặc đang kéo bằng chuột.
  // Màn cảm ứng: chạm/giữ ngón tay không dừng băng chuyền; chỉ lúc vuốt ngang thật (swipingRef) thẻ mới theo ngón tay.
  const [pausedForPointer, setPausedForPointer] = useState(false);
  // Chỉ thông báo vị trí cho trình đọc màn hình khi người dùng tự chuyển thẻ.
  const [announce, setAnnounce] = useState(false);
  const [manualDirection, setManualDirection] = useState<Direction | null>(null);
  // Tăng mỗi lần bắt đầu một lượt trượt để hiệu ứng chạy lại kể cả khi hai lượt cùng hướng nối nhau.
  const [moveSeq, setMoveSeq] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [trackOffset, setTrackOffset] = useState(0);
  const carouselRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const stepRef = useRef(slideStep(initialWidth, visibleCardsForWidth(initialWidth)));
  const swipeStartXRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);
  // Vừa kéo bằng chuột/ngón tay thì chặn cú click ngay sau đó để không mở nhầm món.
  const draggedRef = useRef(false);
  useEffect(() => () => window.clearTimeout(hoverTimerRef.current), []);
  const dragBaseRef = useRef(0);
  // Vị trí băng chuyền lúc bắt đầu kéo (để trả về khi vuốt quá ngắn) và cờ đang vuốt (tạm khựng tự chạy).
  const dragOriginRef = useRef(0);
  const swipingRef = useRef(false);
  const queuedMovesRef = useRef<Direction[]>([]);

  const paintTrack = () => {
    if (trackRef.current) {
      trackRef.current.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
    }
  };

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }

    const carousel = carouselRef.current;
    if (!carousel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setIsInView(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: '48px 0px', threshold: 0.01 },
    );
    observer.observe(carousel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const updatePreference = () => setReducedMotion(media.matches);
    updatePreference();
    media.addEventListener?.('change', updatePreference);
    return () => media.removeEventListener?.('change', updatePreference);
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const measure = (updateRender = false) => {
      const nextWidth = visibleCardsForWidth(window.innerWidth);
      const width = viewport.clientWidth || window.innerWidth;
      setVisibleCount(nextWidth);
      stepRef.current = slideStep(width, nextWidth);
      offsetRef.current %= stepRef.current;
      if (updateRender) setTrackOffset(offsetRef.current);
      if (trackRef.current) {
        trackRef.current.style.transform = `translate3d(-${offsetRef.current}px, 0, 0)`;
      }
    };

    measure();
    const onResize = () => measure(true);
    window.addEventListener('resize', onResize);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure(true));
    observer?.observe(viewport);
    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (
      items.length < 2 ||
      (manualDirection === null &&
        (items.length <= visibleCount ||
          !isInView ||
          reducedMotion ||
          pausedForFocus ||
          pausedForPointer))
    ) {
      return;
    }

    let animationFrame = 0;
    let previousTime: number | null = null;
    let manualStartTime: number | null = null;
    const destination = manualDirection === 'next' ? stepRef.current : 0;
    const start = offsetRef.current;
    // Đoạn còn lại càng ngắn thì trượt càng nhanh, nên bấm lúc thẻ sắp tới vị trí vẫn phản hồi ngay.
    const duration = Math.max(
      MANUAL_MIN_DURATION,
      MANUAL_DURATION * Math.min(1, Math.abs(destination - start) / stepRef.current),
    );

    const animate = (time: number) => {
      if (manualDirection) {
        if (manualStartTime === null) manualStartTime = time;
        const progress = Math.min(1, (time - manualStartTime) / duration);
        const eased = progress * progress * (3 - 2 * progress);
        offsetRef.current = start + (destination - start) * eased;
        if (progress >= 1) {
          // Còn lần bấm đang xếp hàng thì nối tiếp ngay, không khựng giữa hai lượt.
          const queued = queuedMovesRef.current.shift() ?? null;
          offsetRef.current = queued === 'previous' ? stepRef.current : 0;
          // Đổi thẻ và vị trí cùng lúc để tránh nháy thẻ cũ.
          flushSync(() => {
            setTrackOffset(offsetRef.current);
            setCurrentIndex((index) =>
              modulo(index + (manualDirection === 'next' ? 1 : -1), items.length),
            );
            setManualDirection(queued);
            if (queued) setMoveSeq((seq) => seq + 1);
          });
          if (trackRef.current) {
            trackRef.current.style.transform = `translate3d(-${offsetRef.current}px, 0, 0)`;
          }
          return;
        }
      } else if (previousTime !== null && !swipingRef.current) {
        const elapsed = Math.min(time - previousTime, 50);
        offsetRef.current += (elapsed * AUTO_SPEED) / 1000;
        if (offsetRef.current >= stepRef.current) {
          const passedCards = Math.floor(offsetRef.current / stepRef.current);
          offsetRef.current -= passedCards * stepRef.current;
          flushSync(() => {
            setAnnounce(false);
            setTrackOffset(offsetRef.current);
            setCurrentIndex((index) => modulo(index + passedCards, items.length));
          });
        }
      }

      if (trackRef.current) {
        trackRef.current.style.transform = `translate3d(-${offsetRef.current}px, 0, 0)`;
      }
      previousTime = time;
      animationFrame = requestAnimationFrame(animate);
    };

    animationFrame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animationFrame);
  }, [
    isInView,
    items.length,
    manualDirection,
    moveSeq,
    pausedForFocus,
    pausedForPointer,
    reducedMotion,
    visibleCount,
  ]);

  const canMove = items.length > visibleCount;
  // Giữ hai thẻ đệm để tải ảnh trước khi chúng vào khung nhìn.
  const renderedCount = Math.min(items.length, visibleCount + (canMove ? 2 : 0));
  const firstItemIndex = currentIndex + (manualDirection === 'previous' ? -1 : 0);
  const renderedItems = Array.from({ length: renderedCount }, (_, index) => {
    const absoluteIndex = firstItemIndex + index;
    return items[modulo(absoluteIndex, items.length)]!;
  });
  const shownStart = items.length ? currentIndex + 1 : 0;
  const shownEnd = items.length ? modulo(currentIndex + visibleCount - 1, items.length) + 1 : 0;

  const startMove = (direction: Direction) => {
    setAnnounce(true);
    if (reducedMotion) {
      setCurrentIndex((index) => modulo(index + (direction === 'next' ? 1 : -1), items.length));
      offsetRef.current = 0;
      setTrackOffset(0);
      return;
    }
    if (direction === 'previous') {
      // Thêm thẻ trước vào đầu và trượt về vị trí gốc.
      offsetRef.current = stepRef.current + offsetRef.current;
    }
    setTrackOffset(offsetRef.current);
    setManualDirection(direction);
    setMoveSeq((seq) => seq + 1);
  };

  const move = (direction: Direction) => {
    if (!canMove) return;
    if (manualDirection) {
      // Đang trượt dở: xếp hàng lần bấm để thẻ vẫn chuyển ngay sau đó, không bỏ qua, không khóa nút.
      if (queuedMovesRef.current.length < MAX_QUEUED_MOVES) queuedMovesRef.current.push(direction);
      return;
    }
    startMove(direction);
  };

  // Vị trí băng chuyền khi kéo: kéo trái đi theo ngón tay tối đa một thẻ, kéo phải chỉ nhích nhẹ (đàn hồi).
  const dragOffset = (delta: number) =>
    delta < 0 ? Math.min(-delta, stepRef.current) : -delta * PREVIOUS_DRAG_RESISTANCE;

  return (
    <section
      aria-label={label}
      aria-roledescription={t('băng chuyền món ăn')}
      className={`showcase-carousel${bleed ? ' showcase-carousel--bleed' : ''}${canMove ? ' is-draggable' : ''}`}
      ref={carouselRef}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = window.setTimeout(
          () => setPausedForPointer(true),
          HOVER_PAUSE_DELAY,
        );
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(hoverTimerRef.current);
        setPausedForPointer(false);
      }}
      onPointerDown={(event) => {
        setPausedForFocus(false);
        draggedRef.current = false;
        swipingRef.current = false;
        const target = event.target as HTMLElement;
        // Chuột: chỉ kéo bằng nút trái, bỏ qua khi bấm vào nút (mũi tên, tim lưu món).
        const isMouseDrag =
          event.pointerType === 'mouse' && event.button === 0 && !target.closest('button');
        // Ngón tay: chạm/giữ không dừng băng chuyền; riêng mũi tên bấm là chuyển thẻ ngay, không tính là vuốt.
        const isTouchSwipe =
          event.pointerType === 'touch' && !target.closest('.showcase-carousel__arrow');
        if (isMouseDrag) setPausedForPointer(true);
        swipeStartXRef.current =
          (isTouchSwipe || isMouseDrag) && !manualDirection ? event.clientX : null;
        dragBaseRef.current = offsetRef.current;
      }}
      onPointerMove={(event) => {
        const startX = swipeStartXRef.current;
        if (startX === null || !canMove) return;
        // Băng chuyền đi theo ngón tay/chuột; trình duyệt vẫn lo phần cuộn dọc (touch-action: pan-y).
        const delta = event.clientX - startX;
        if (!draggedRef.current) {
          if (Math.abs(delta) <= 6) return;
          draggedRef.current = true;
          // Từ lúc này mới là vuốt thật: tạm khựng tự chạy. Ngón tay có thể đã giữ trên thẻ một lúc khi băng chuyền
          // vẫn chạy, nên lấy vị trí hiện tại làm gốc để thẻ không giật về chỗ cũ.
          swipingRef.current = true;
          dragOriginRef.current = offsetRef.current;
          dragBaseRef.current = offsetRef.current - dragOffset(delta);
          if (event.pointerType === 'mouse')
            event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        offsetRef.current = Math.min(stepRef.current, dragBaseRef.current + dragOffset(delta));
        paintTrack();
      }}
      onPointerUp={(event) => {
        const startX = swipeStartXRef.current;
        swipeStartXRef.current = null;
        swipingRef.current = false;
        if (event.pointerType === 'mouse' && startX !== null) {
          // Chuột vẫn nằm trên băng chuyền: đếm lại 3 giây rồi mới dừng.
          setPausedForPointer(false);
          window.clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = window.setTimeout(
            () => setPausedForPointer(true),
            HOVER_PAUSE_DELAY,
          );
        }
        if (startX === null) return;
        if (Math.abs(event.clientX - startX) < SWIPE_THRESHOLD) {
          // Vuốt quá ngắn: trả thẻ về chỗ cũ (chạm/giữ không kéo thì không đụng tới vị trí đang chạy).
          if (draggedRef.current) {
            offsetRef.current = dragOriginRef.current;
            paintTrack();
          }
          return;
        }
        move(event.clientX < startX ? 'next' : 'previous');
      }}
      // Chặn kéo-thả liên kết/ảnh mặc định của trình duyệt để kéo băng chuyền bằng chuột được mượt.
      onDragStart={(event) => event.preventDefault()}
      onClickCapture={(event) => {
        if (!draggedRef.current) return;
        draggedRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerCancel={(event) => {
        if (event.pointerType === 'mouse') setPausedForPointer(false);
        if (swipeStartXRef.current !== null && draggedRef.current) {
          offsetRef.current = dragOriginRef.current;
          paintTrack();
        }
        swipeStartXRef.current = null;
        swipingRef.current = false;
      }}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
          setPausedForFocus(true);
        }
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setPausedForFocus(false);
        }
      }}
    >
      {/* Không hiện bộ đếm vị trí; chỉ trình đọc màn hình nghe vị trí khi người dùng tự chuyển thẻ. */}
      <div aria-live="polite" className="visually-hidden">
        {announce ? `${label} ${shownStart}–${shownEnd} / ${items.length}` : ''}
      </div>
      <div className="showcase-carousel__stage">
        <button
          aria-label={t('{label} trước', { label })}
          className="showcase-carousel__arrow showcase-carousel__arrow--previous"
          disabled={!canMove}
          onClick={() => move('previous')}
          type="button"
        >
          <AppIcon name="arrow" size={19} />
        </button>
        <div className="showcase-carousel__viewport" ref={viewportRef}>
          <div
            className="showcase-carousel__track"
            data-position={shownStart}
            data-visible-count={visibleCount}
            ref={trackRef}
            style={{ transform: `translate3d(-${trackOffset}px, 0, 0)` }}
          >
            {renderedItems.map((item) => (
              <div className="showcase-carousel__item" key={getKey(item)}>
                {renderItem(item)}
              </div>
            ))}
          </div>
        </div>
        <button
          aria-label={t('{label} tiếp', { label })}
          className="showcase-carousel__arrow showcase-carousel__arrow--next"
          disabled={!canMove}
          onClick={() => move('next')}
          type="button"
        >
          <AppIcon name="arrow" size={19} />
        </button>
      </div>
    </section>
  );
}
