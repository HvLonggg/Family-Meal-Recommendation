import { useEffect, useMemo, useRef, type PointerEvent } from 'react';

import { prefetchRecipeImage, type PrefetchableRecipe } from '@/lib/imagePrefetch';

/** Thẻ phải nằm yên trong khung nhìn chừng này mới nạp trước (lướt nhanh qua thì bỏ qua). */
const DWELL_MS = 700;

/**
 * Nạp trước ảnh trang chi tiết: khi thẻ món dừng trong khung nhìn (lúc trình duyệt rảnh)
 * và ngay khi người dùng có ý định bấm (rê chuột, chạm, focus bàn phím).
 * Trả về `ref` và các sự kiện để gắn lên phần tử gốc của thẻ.
 */
export function useRecipeImagePrefetch<T extends HTMLElement>({
  slug,
  image,
  imageSrcSet,
}: PrefetchableRecipe) {
  const ref = useRef<T>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const target = { slug, image, imageSrcSet };
    let timer: number | undefined;
    let idle: number | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      timer = undefined;
      idle = undefined;
    };
    const run = () => {
      prefetchRecipeImage(target);
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        cancel();
        if (!entry?.isIntersecting) return;
        timer = window.setTimeout(() => {
          if (typeof window.requestIdleCallback === 'function') {
            idle = window.requestIdleCallback(run, { timeout: 2000 });
          } else {
            run();
          }
        }, DWELL_MS);
      },
      { threshold: 0.6 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [slug, image, imageSrcSet]);

  const intent = useMemo(() => {
    const target = { slug, image, imageSrcSet };
    const prefetchNow = () => {
      prefetchRecipeImage(target, true);
    };
    return {
      onFocus: prefetchNow,
      onPointerDown: prefetchNow,
      onPointerEnter: (event: PointerEvent<T>) => {
        if (event.pointerType === 'mouse') prefetchNow();
      },
    };
  }, [slug, image, imageSrcSet]);

  return { ref, ...intent };
}
