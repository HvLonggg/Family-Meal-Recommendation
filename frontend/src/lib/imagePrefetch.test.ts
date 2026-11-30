import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canPrefetchImages,
  createImagePrefetcher,
  DETAIL_IMAGE_SIZES,
  parseSrcSet,
  pickSrcSetUrl,
  prefetchRecipeImage,
  recallCardImage,
  rememberCardImage,
  slotWidthFromSizes,
} from '@/lib/imagePrefetch';

const SRC_SET =
  '/images/a-480.webp 480w, /images/a-960.webp 960w, /images/a-1600.webp 1536w, /images/a-3840.webp 3840w';

function setConnection(value: object | undefined) {
  Object.defineProperty(navigator, 'connection', { configurable: true, value });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'connection');
  vi.restoreAllMocks();
});

describe('chọn bản ảnh trong srcset', () => {
  it('đọc và sắp xếp các bản ảnh theo bề rộng', () => {
    expect(parseSrcSet('/b.webp 960w, /a.webp 480w, /bad.webp')).toEqual([
      { url: '/a.webp', width: 480 },
      { url: '/b.webp', width: 960 },
    ]);
    expect(parseSrcSet(undefined)).toEqual([]);
  });

  it('tính bề rộng khung theo thuộc tính sizes của ảnh chi tiết', () => {
    expect(slotWidthFromSizes(DETAIL_IMAGE_SIZES, 1440)).toBe(640);
    expect(slotWidthFromSizes(DETAIL_IMAGE_SIZES, 1024)).toBeCloseTo(563.2);
    expect(slotWidthFromSizes(DETAIL_IMAGE_SIZES, 390)).toBeCloseTo(351);
    expect(slotWidthFromSizes('(max-width: 600px) 200px, 50vw', 500)).toBe(200);
    expect(slotWidthFromSizes('(max-width: 600px) 200px, 50vw', 800)).toBe(400);
  });

  it('chọn bản nhỏ nhất đủ nét, hoặc bản lớn nhất nếu không đủ', () => {
    expect(pickSrcSetUrl('/a.webp', SRC_SET, 640, 1)).toBe('/images/a-960.webp');
    expect(pickSrcSetUrl('/a.webp', SRC_SET, 351, 3)).toBe('/images/a-1600.webp');
    expect(pickSrcSetUrl('/a.webp', SRC_SET, 2000, 3)).toBe('/images/a-3840.webp');
    expect(pickSrcSetUrl('/a.webp', undefined, 640, 1)).toBe('/a.webp');
  });
});

describe('điều kiện nạp trước', () => {
  it('bỏ qua khi bật tiết kiệm dữ liệu hoặc mạng 2G', () => {
    expect(canPrefetchImages(true)).toBe(true);
    setConnection({ saveData: true });
    expect(canPrefetchImages(true)).toBe(false);
    setConnection({ effectiveType: '2g' });
    expect(canPrefetchImages(true)).toBe(false);
    setConnection({ effectiveType: 'slow-2g' });
    expect(canPrefetchImages(true)).toBe(false);
  });

  it('mạng 3G chỉ nạp khi người dùng có ý định rõ', () => {
    setConnection({ effectiveType: '3g' });
    expect(canPrefetchImages(false)).toBe(false);
    expect(canPrefetchImages(true)).toBe(true);
    setConnection({ effectiveType: '4g' });
    expect(canPrefetchImages(false)).toBe(true);
  });
});

describe('hàng đợi nạp ảnh', () => {
  function setup(options: Partial<{ maxConcurrent: number; maxQueue: number; maxTotal: number }>) {
    const started: string[] = [];
    const finishers = new Map<string, () => void>();
    const prefetcher = createImagePrefetcher({
      maxConcurrent: 2,
      maxQueue: 3,
      maxTotal: 10,
      ...options,
      load: (url, done) => {
        started.push(url);
        finishers.set(url, done);
      },
    });
    return { prefetcher, started, finish: (url: string) => finishers.get(url)?.() };
  }

  it('chỉ tải đồng thời tối đa maxConcurrent ảnh và nối tiếp khi xong', () => {
    const { prefetcher, started, finish } = setup({});
    for (const url of ['a', 'b', 'c']) prefetcher.request(url);
    expect(started).toEqual(['a', 'b']);
    finish('a');
    expect(started).toEqual(['a', 'b', 'c']);
    // Gọi done lần hai không làm lệch bộ đếm.
    finish('a');
    expect(prefetcher.stats().active).toBe(2);
  });

  it('không tải lại ảnh đã xin', () => {
    const { prefetcher, started } = setup({});
    expect(prefetcher.request('a')).toBe(true);
    expect(prefetcher.request('a')).toBe(false);
    expect(started).toEqual(['a']);
  });

  it('bỏ ảnh tự nạp khi hàng đợi đầy, nhưng ảnh theo ý định người dùng chen lên đầu', () => {
    const { prefetcher, started, finish } = setup({ maxConcurrent: 1, maxQueue: 2 });
    prefetcher.request('a');
    prefetcher.request('b');
    prefetcher.request('c');
    expect(prefetcher.request('d')).toBe(false);
    expect(prefetcher.request('urgent', true)).toBe(true);
    // Hàng đầy (b, c) nên ảnh chờ lâu nhất bị bỏ để chừa chỗ.
    expect(prefetcher.stats().queued).toBe(2);
    finish('a');
    expect(started).toEqual(['a', 'urgent']);
    // Ảnh bị bỏ không bị khóa vĩnh viễn: được phép xin lại.
    expect(prefetcher.request('c')).toBe(true);
  });

  it('giới hạn tổng số ảnh tự nạp nhưng vẫn nhận ảnh theo ý định người dùng', () => {
    const { prefetcher, finish } = setup({ maxConcurrent: 5, maxQueue: 5, maxTotal: 2 });
    expect(prefetcher.request('a')).toBe(true);
    expect(prefetcher.request('b')).toBe(true);
    finish('a');
    finish('b');
    expect(prefetcher.request('c')).toBe(false);
    expect(prefetcher.request('c', true)).toBe(true);
    // Có trần cứng: gấp 3 lần maxTotal.
    expect(prefetcher.request('d', true)).toBe(true);
    expect(prefetcher.request('e', true)).toBe(true);
    expect(prefetcher.request('f', true)).toBe(true);
    expect(prefetcher.request('g', true)).toBe(false);
  });

  it('không kẹt hàng đợi khi hàm tải ném lỗi', () => {
    const started: string[] = [];
    const prefetcher = createImagePrefetcher({
      maxConcurrent: 1,
      maxQueue: 5,
      maxTotal: 5,
      load: (url) => {
        started.push(url);
        if (url === 'bad') throw new Error('lỗi');
      },
    });
    prefetcher.request('bad');
    prefetcher.request('good');
    expect(started).toEqual(['bad', 'good']);
  });
});

describe('nạp trước ảnh chi tiết của món', () => {
  const recipe = { slug: 'mon-thu-nghiem', image: '/images/a-960.webp', imageSrcSet: SRC_SET };

  function mockImages() {
    const created: { src: string; fetchPriority: string }[] = [];
    vi.stubGlobal(
      'Image',
      class {
        decoding = '';
        fetchPriority = '';
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = '';
        constructor() {
          created.push(this);
        }
      },
    );
    return created;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('tải ảnh bằng ưu tiên thấp, và bỏ qua nếu thẻ món đã tải đúng bản ảnh đó', () => {
    const created = mockImages();
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('devicePixelRatio', 1);

    rememberCardImage(recipe.slug, `${window.location.origin}/images/a-960.webp`);
    expect(prefetchRecipeImage(recipe)).toBe(false);
    expect(created).toHaveLength(0);

    rememberCardImage(recipe.slug, '/images/a-480.webp');
    expect(prefetchRecipeImage(recipe)).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ src: '/images/a-960.webp', fetchPriority: 'low' });
  });

  it('không nạp ảnh khác nguồn hoặc data URL, và không ghi nhớ chúng', () => {
    const created = mockImages();
    expect(
      prefetchRecipeImage({ slug: 'ngoai', image: 'https://example.org/x.webp', imageSrcSet: '' }),
    ).toBe(false);
    expect(prefetchRecipeImage({ slug: 'data', image: 'data:image/png;base64,AAAA' })).toBe(false);
    rememberCardImage('ngoai', 'https://example.org/x.webp');
    expect(recallCardImage('ngoai')).toBeUndefined();
    expect(created).toHaveLength(0);
  });

  it('tiết kiệm dữ liệu thì không nạp gì', () => {
    const created = mockImages();
    setConnection({ saveData: true });
    expect(prefetchRecipeImage({ ...recipe, slug: 'tiet-kiem' }, true)).toBe(false);
    expect(created).toHaveLength(0);
  });
});
