import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { sortCatalogRecipes } from '@/data/recipeCatalogFilters';
import {
  getRecipe,
  getSourceRecipeCatalog,
  replaceRecipeCatalog,
  type Recipe,
} from '@/data/recipes';
import { matchesRecipeSearch } from '@/data/recipeSearch';

// Các lỗi “tìm ra món không đúng tên” đo được trên kho ~812 món thật, thu gọn thành món mẫu.
const base = getRecipe('ca-chep-kho-rieng')!;
let sequence = 0;

function dish(
  name: string,
  {
    ingredients = ['Muối'],
    ...overrides
  }: Omit<Partial<Recipe>, 'ingredients'> & { ingredients?: string[] } = {},
): Recipe {
  sequence += 1;
  return {
    ...base,
    slug: `precision-${sequence}`,
    name,
    excerpt: '',
    category: 'Món mặn',
    region: 'Bắc',
    regions: [],
    provinces: [],
    aliases: [],
    tags: [],
    ingredients: [
      {
        group: 'Nguyên liệu chính',
        items: ingredients.map((ingredient) => ({ name: ingredient, amount: 100, unit: 'g' })),
      },
    ],
    ...overrides,
  };
}

// Kho thật đặt nhóm “Bún, phở, mì và miến” vào thẻ loại món.
const noodleCategory = { category: 'Món nước' as const, tags: ['Bún, phở, mì và miến'] };
const fixtures = [
  dish('Phở bò Hà Nội', { ...noodleCategory, ingredients: ['Bánh phở', 'Thịt bò'] }),
  dish('Phở gà', { ...noodleCategory, ingredients: ['Bánh phở', 'Thịt gà'] }),
  dish('Phở cuốn', { ...noodleCategory, ingredients: ['Bánh phở lá', 'Thịt bò'] }),
  dish('Bánh canh cá lóc', { ...noodleCategory, ingredients: ['Bánh canh', 'Cá lóc'] }),
  dish('Bún riêu cua', { ...noodleCategory, ingredients: ['Bún', 'Cua đồng', 'Mắm tôm'] }),
  dish('Bò kho', { ingredients: ['Thịt bò', 'Cà rốt'] }),
  dish('Bò lúc lắc', { ingredients: ['Thịt bò', 'Hành tây'] }),
  dish('Bò xào hoa thiên lý', {
    tags: ['bữa cơm gia đình'],
    ingredients: ['Thịt bò', 'Hoa thiên lý'],
  }),
  dish('Canh kiểm Nam Bộ', { category: 'Món canh', ingredients: ['Bí đỏ', 'Khoai môn'] }),
  dish('Bánh mì nướng tỏi', { ingredients: ['Bánh mì', 'Bơ', 'Tỏi'] }),
  dish('Cơm tấm', { ingredients: ['Gạo tấm', 'Sườn heo'] }),
  dish('Cơm rang dưa bò', { ingredients: ['Cơm nguội', 'Thịt bò'] }),
  dish('Cơm gà', { ingredients: ['Cơm', 'Thịt gà'] }),
  dish('Cá kho tộ', { ingredients: ['Cá basa', 'Nước mắm'] }),
  dish('Thịt kho trứng', { ingredients: ['Thịt ba chỉ', 'Trứng vịt'] }),
  dish('Gà kho gừng', { ingredients: ['Thịt gà', 'Gừng'] }),
  dish('Canh bí tôm khô', { category: 'Món canh', ingredients: ['Bí xanh', 'Tôm khô'] }),
  dish('Tôm rang thịt', { ingredients: ['Tôm', 'Thịt ba chỉ'] }),
  dish('Tôm hấp sả', { ingredients: ['Tôm', 'Sả'] }),
  dish('Canh rau ngót nấu tôm', { category: 'Món canh', ingredients: ['Rau ngót', 'Tôm'] }),
  dish('Nem rán', { ingredients: ['Thịt heo', 'Miến'] }),
  dish('Nem lụi', { ingredients: ['Thịt heo', 'Sả'] }),
  dish('Nem chua', { ingredients: ['Thịt heo', 'Bì lợn'] }),
  dish('Bún mắm nêm', { ...noodleCategory, ingredients: ['Bún', 'Mắm nêm'] }),
  dish('Rau cải luộc', { ingredients: ['Rau cải', 'Hạt nêm'] }),
  dish('Bánh xèo', { ingredients: ['Bột gạo', 'Tôm'] }),
  dish('Bánh xèo chay', { ingredients: ['Bột gạo', 'Nấm'] }),
  dish('Bánh canh bột xắt', { ...noodleCategory, ingredients: ['Bột gạo', 'Thịt vịt'] }),
];

let original: Recipe[] = [];

beforeAll(() => {
  original = [...getSourceRecipeCatalog()];
  // Dấu ưu tiên của từ gõ không dấu được tính từ tên món của kho đang dùng.
  replaceRecipeCatalog(fixtures);
});

afterAll(() => {
  replaceRecipeCatalog(original);
});

function search(query: string) {
  return sortCatalogRecipes(
    fixtures.filter((recipe) => matchesRecipeSearch(recipe, query, fixtures)),
    'relevant',
    query,
  ).map((recipe) => recipe.name);
}

describe('search precision on dish names', () => {
  it('ignores dish-type labels and tags once enough dishes match by name', () => {
    // Loại món “Bún, phở, mì và miến” không làm Bánh canh / Bún riêu thành kết quả của “phở”.
    expect(search('phở').sort()).toEqual(['Phở bò Hà Nội', 'Phở cuốn', 'Phở gà']);
    // Thẻ “bữa cơm gia đình” không làm món bò xào thành kết quả của “cơm”.
    expect(search('cơm')).not.toContain('Bò xào hoa thiên lý');
    expect(search('cơm').slice(0, 3)).toEqual(['Cơm gà', 'Cơm tấm', 'Cơm rang dưa bò']);
  });

  it('does not treat condiments such as mắm tôm, nước mắm or hạt nêm as main ingredients', () => {
    expect(search('tôm')).not.toContain('Bún riêu cua');
    expect(search('bún tôm')).not.toContain('Bún riêu cua');
    expect(search('nem')).not.toContain('Rau cải luộc');
  });

  it('ranks the common accent of an unaccented word before rare look-alikes', () => {
    const bo = search('bo');
    // “bo” → bò trước; “Nam Bộ” chỉ là cách viết hiếm, vẫn còn để chịu lỗi gõ không dấu.
    expect(bo.indexOf('Canh kiểm Nam Bộ')).toBeGreaterThan(bo.indexOf('Bò xào hoa thiên lý'));
    expect(bo.indexOf('Canh kiểm Nam Bộ')).toBeGreaterThan(bo.indexOf('Phở bò Hà Nội'));
    // Bơ (nguyên liệu) không phải bò.
    expect(bo).not.toContain('Bánh mì nướng tỏi');

    const kho = search('kho');
    expect(kho.indexOf('Canh bí tôm khô')).toBe(kho.length - 1);
    expect(kho.slice(0, 2)).toEqual(['Bò kho', 'Cá kho tộ']);

    const nem = search('nem');
    expect(nem.slice(0, 3)).toEqual(['Nem chua', 'Nem lụi', 'Nem rán']);
    expect(nem.at(-1)).toBe('Bún mắm nêm');
  });

  it('keeps a one-letter last word attached to the words before it', () => {
    expect(search('bánh x')).toEqual(['Bánh xèo', 'Bánh xèo chay']);
    expect(search('banh x')).toEqual(['Bánh xèo', 'Bánh xèo chay']);
  });

  it('still falls back to labels when almost nothing matches by name', () => {
    // Không món nào tên có “miến”: loại món vẫn giúp tìm ra món nước.
    expect(search('miến')).toEqual(expect.arrayContaining(['Bánh canh cá lóc', 'Bún riêu cua']));
  });
});
