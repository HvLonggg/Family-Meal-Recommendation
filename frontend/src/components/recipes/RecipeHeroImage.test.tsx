import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecipeHeroImage } from '@/components/recipes/RecipeHeroImage';
import { rememberCardImage } from '@/lib/imagePrefetch';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const props = {
  alt: 'Đĩa thử nghiệm',
  slug: 'hero-thu-nghiem',
  src: '/images/a-960.webp',
  srcSet: '/images/a-480.webp 480w, /images/a-960.webp 960w',
};

describe('RecipeHeroImage', () => {
  it('ảnh chính ưu tiên cao, giải mã bất đồng bộ và có kích thước để không xô bố cục', () => {
    render(<RecipeHeroImage {...props} />);
    const image = screen.getByRole('img', { name: props.alt });
    expect(image).toHaveAttribute('fetchpriority', 'high');
    expect(image).toHaveAttribute('decoding', 'async');
    expect(image).toHaveAttribute('width', '640');
    expect(image).toHaveAttribute('height', '557');
    // Không có ảnh thẻ nào được ghi nhớ: không có ảnh tạm.
    expect(document.querySelector('.recipe-hero__placeholder')).toBeNull();
  });

  it('hiện ảnh thẻ đã tải làm ảnh tạm rồi bỏ đi khi ảnh nét tải xong', () => {
    vi.useFakeTimers();
    rememberCardImage('hero-co-the', '/images/a-480.webp');
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValue(1000);
    render(<RecipeHeroImage {...props} slug="hero-co-the" />);

    const placeholder = document.querySelector('.recipe-hero__placeholder');
    expect(placeholder).toHaveAttribute('src', '/images/a-480.webp');
    expect(placeholder).toHaveAttribute('aria-hidden', 'true');

    // Ảnh nét tải chậm (> 80 ms): mờ dần rồi gỡ ảnh tạm.
    nowSpy.mockReturnValue(1400);
    fireEvent.load(screen.getByRole('img', { name: props.alt }));
    expect(document.querySelector('.recipe-hero__placeholder')).toHaveClass('is-leaving');
    expect(screen.getByRole('img', { name: props.alt })).toHaveClass('is-entering');
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(document.querySelector('.recipe-hero__placeholder')).toBeNull();
  });

  it('ảnh có sẵn trong bộ nhớ đệm (tải gần như tức thì) thì hiện ngay, không làm mờ', () => {
    rememberCardImage('hero-cache', '/images/a-480.webp');
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValue(2000);
    render(<RecipeHeroImage {...props} slug="hero-cache" />);
    nowSpy.mockReturnValue(2010);
    fireEvent.load(screen.getByRole('img', { name: props.alt }));
    expect(document.querySelector('.recipe-hero__placeholder')).toBeNull();
    expect(screen.getByRole('img', { name: props.alt })).not.toHaveClass('is-entering');
  });
});
