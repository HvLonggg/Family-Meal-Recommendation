/**
 * Nạp trước ảnh chi tiết món để bấm vào món là ảnh hiện ngay.
 * Chỉ tải ảnh cùng nguồn, ưu tiên thấp, giới hạn số ảnh tải đồng thời và tổng số ảnh;
 * bỏ qua khi bật tiết kiệm dữ liệu hoặc mạng 2G.
 */

/** `sizes` của ảnh hero trang chi tiết món; dùng chung để chọn đúng bản ảnh khi nạp trước. */
export const DETAIL_IMAGE_SIZES = '(min-width: 1320px) 640px, (min-width: 960px) 55vw, 90vw';

export interface SrcSetCandidate {
  url: string;
  width: number;
}

export function parseSrcSet(srcSet: string | undefined): SrcSetCandidate[] {
  if (!srcSet) return [];
  const candidates: SrcSetCandidate[] = [];
  for (const part of srcSet.split(',')) {
    const [url, descriptor] = part.trim().split(/\s+/);
    const match = /^(\d+)w$/.exec(descriptor ?? '');
    if (url && match) candidates.push({ url, width: Number(match[1]) });
  }
  return candidates.sort((a, b) => a.width - b.width);
}

/** Bề rộng (px CSS) của khung ảnh theo thuộc tính `sizes` ở khung nhìn hiện tại. */
export function slotWidthFromSizes(sizes: string, viewportWidth: number): number {
  for (const entry of sizes.split(',')) {
    const match =
      /^\s*(?:\(\s*(min|max)-width:\s*(\d+(?:\.\d+)?)px\s*\)\s+)?(\d+(?:\.\d+)?)(px|vw)\s*$/.exec(
        entry,
      );
    if (!match) continue;
    const [, bound, limit, amount, unit] = match;
    if (bound === 'min' && viewportWidth < Number(limit)) continue;
    if (bound === 'max' && viewportWidth > Number(limit)) continue;
    return unit === 'vw' ? (viewportWidth * Number(amount)) / 100 : Number(amount);
  }
  return viewportWidth;
}

/** Chọn bản ảnh nhỏ nhất đủ nét cho khung và mật độ điểm ảnh, giống cách trình duyệt chọn. */
export function pickSrcSetUrl(
  src: string,
  srcSet: string | undefined,
  slotWidth: number,
  density: number,
): string {
  const candidates = parseSrcSet(srcSet);
  if (!candidates.length) return src;
  const target = slotWidth * density;
  return (candidates.find((candidate) => candidate.width >= target) ?? candidates.at(-1)!).url;
}

/** Tiết kiệm dữ liệu / mạng chậm: không nạp trước. Mạng 3G chỉ nạp khi người dùng có ý định rõ. */
export function canPrefetchImages(urgent: boolean): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  if (connection?.saveData) return false;
  const type = connection?.effectiveType;
  if (type === 'slow-2g' || type === '2g') return false;
  if (type === '3g' && !urgent) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  return true;
}

export interface ImagePrefetcherOptions {
  /** Số ảnh tải cùng lúc tối đa. */
  maxConcurrent: number;
  /** Số ảnh chờ tối đa; ảnh nạp theo ý định người dùng được chen lên đầu hàng. */
  maxQueue: number;
  /** Tổng số ảnh tự nạp trước trong một phiên (ảnh theo ý định người dùng được nới gấp 3). */
  maxTotal: number;
  load: (url: string, done: () => void, urgent: boolean) => void;
}

export function createImagePrefetcher(options: ImagePrefetcherOptions) {
  const seen = new Set<string>();
  const queue: { url: string; urgent: boolean }[] = [];
  let active = 0;

  function pump() {
    while (active < options.maxConcurrent && queue.length) {
      const job = queue.shift()!;
      active += 1;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        active -= 1;
        pump();
      };
      try {
        options.load(job.url, done, job.urgent);
      } catch {
        done();
      }
    }
  }

  return {
    /** Trả về true nếu ảnh được xếp hàng tải. */
    request(url: string, urgent = false): boolean {
      if (seen.has(url)) return false;
      // Ảnh theo ý định người dùng được nới giới hạn tổng gấp 3 (vuốt chạm qua nhiều thẻ vẫn có trần).
      const total = urgent ? options.maxTotal * 3 : options.maxTotal;
      if (seen.size >= total || (!urgent && queue.length >= options.maxQueue)) return false;
      seen.add(url);
      if (urgent) {
        queue.unshift({ url, urgent });
        // Hàng đầy: bỏ ảnh chờ lâu nhất để chừa chỗ, ảnh đó có thể được xin lại sau.
        while (queue.length > options.maxQueue) seen.delete(queue.pop()!.url);
      } else {
        queue.push({ url, urgent });
      }
      pump();
      return true;
    },
    stats: () => ({ active, queued: queue.length, seen: seen.size }),
  };
}

const LOAD_TIMEOUT_MS = 8000;

function loadWithImage(url: string, done: () => void, urgent: boolean) {
  const image = new Image();
  const timer = window.setTimeout(done, LOAD_TIMEOUT_MS);
  const finish = () => {
    window.clearTimeout(timer);
    done();
  };
  image.decoding = 'async';
  image.fetchPriority = urgent ? 'auto' : 'low';
  image.onload = finish;
  image.onerror = finish;
  image.src = url;
}

const prefetcher = createImagePrefetcher({
  maxConcurrent: 2,
  maxQueue: 12,
  maxTotal: 60,
  load: loadWithImage,
});

// Ảnh thẻ món đã tải xong theo slug: trang chi tiết dùng làm ảnh tạm (đã nằm trong bộ nhớ đệm)
// trong lúc ảnh lớn hơn còn đang tải.
const MAX_REMEMBERED = 150;
const cardImages = new Map<string, string>();

function isSameOriginUrl(url: string) {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function absoluteUrl(url: string) {
  return new URL(url, window.location.href).href;
}

export function rememberCardImage(slug: string, url: string | undefined) {
  if (!url || !isSameOriginUrl(url)) return;
  cardImages.delete(slug);
  cardImages.set(slug, url);
  while (cardImages.size > MAX_REMEMBERED) {
    const oldest = cardImages.keys().next().value;
    if (oldest === undefined) break;
    cardImages.delete(oldest);
  }
}

export function recallCardImage(slug: string): string | undefined {
  return cardImages.get(slug);
}

export interface PrefetchableRecipe {
  slug: string;
  image: string;
  imageSrcSet?: string;
}

/** URL ảnh mà trang chi tiết sẽ chọn cho món này ở khung nhìn hiện tại. */
export function detailImageUrl(recipe: PrefetchableRecipe): string {
  const slot = slotWidthFromSizes(DETAIL_IMAGE_SIZES, window.innerWidth);
  return pickSrcSetUrl(recipe.image, recipe.imageSrcSet, slot, window.devicePixelRatio || 1);
}

/**
 * Nạp trước ảnh trang chi tiết của món. `urgent` = người dùng sắp bấm vào (rê chuột, chạm, focus):
 * bỏ qua giới hạn tổng và chen lên đầu hàng. Bỏ qua nếu thẻ món đã tải đúng bản ảnh đó.
 */
export function prefetchRecipeImage(recipe: PrefetchableRecipe, urgent = false): boolean {
  if (typeof window === 'undefined' || !canPrefetchImages(urgent)) return false;
  const url = detailImageUrl(recipe);
  if (!isSameOriginUrl(url)) return false;
  const known = cardImages.get(recipe.slug);
  if (known && absoluteUrl(known) === absoluteUrl(url)) return false;
  return prefetcher.request(url, urgent);
}
