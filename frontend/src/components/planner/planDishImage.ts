import { dishImage } from '@/data/dishImages';

/**
 * Thuộc tính ảnh món cho hình tròn nhỏ. Bỏ phần tự cắt/phóng to ảnh tách nền của `dishImage`
 * (nó phóng cả khung ảnh) để các hình tròn cạnh nhau luôn cùng cỡ.
 */
export function planDishImage(slug: string, fallback: string | null | undefined, sizes: string) {
  const { src, srcSet, sizes: imageSizes } = dishImage(slug, fallback, sizes);
  return { src, srcSet, sizes: imageSizes };
}
