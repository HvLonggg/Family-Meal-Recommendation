import { useCallback, useEffect, useRef, useState } from 'react';

import { fitDishCutout } from '@/lib/fitDishCutout';
import { DETAIL_IMAGE_SIZES, recallCardImage } from '@/lib/imagePrefetch';
import './recipe-hero-image.css';

/** Ảnh tải nhanh hơn mức này coi như có sẵn trong bộ nhớ đệm: hiện ngay, không làm mờ dần. */
const INSTANT_MS = 80;
const FADE_MS = 260;

type Phase = 'loading' | 'fading' | 'done';

interface RecipeHeroImageProps {
  slug: string;
  src: string;
  srcSet?: string;
  alt: string;
}

/**
 * Ảnh chính trang chi tiết món. Nếu thẻ món đã tải ảnh thì dùng nó (đã nằm trong bộ nhớ đệm)
 * làm ảnh tạm bên dưới và làm mờ dần sang bản đủ nét khi tải xong, thay vì để trống.
 * Đặt `key={slug}` ở nơi dùng để mỗi món có trạng thái riêng.
 */
export function RecipeHeroImage({ slug, src, srcSet, alt }: RecipeHeroImageProps) {
  const [placeholder] = useState(() => recallCardImage(slug));
  const [phase, setPhase] = useState<Phase>('loading');
  const mountedAt = useRef<number>(undefined);
  const markMounted = useCallback((node: HTMLDivElement | null) => {
    if (node && mountedAt.current === undefined) mountedAt.current = performance.now();
  }, []);

  useEffect(() => {
    if (phase !== 'fading') return;
    const timer = window.setTimeout(() => setPhase('done'), FADE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return (
    <div className="recipe-hero" ref={markMounted}>
      {placeholder && phase !== 'done' ? (
        <img
          alt=""
          aria-hidden="true"
          className={`recipe-hero__placeholder${phase === 'fading' ? ' is-leaving' : ''}`}
          decoding="async"
          src={placeholder}
        />
      ) : null}
      <img
        alt={alt}
        className={`recipe-hero__image${phase === 'fading' ? ' is-entering' : ''}`}
        decoding="async"
        fetchPriority="high"
        height={557}
        onLoad={(event) => {
          fitDishCutout(event.currentTarget);
          const elapsed = performance.now() - (mountedAt.current ?? 0);
          setPhase(elapsed > INSTANT_MS ? 'fading' : 'done');
        }}
        sizes={DETAIL_IMAGE_SIZES}
        src={src}
        srcSet={srcSet}
        width={640}
      />
    </div>
  );
}
