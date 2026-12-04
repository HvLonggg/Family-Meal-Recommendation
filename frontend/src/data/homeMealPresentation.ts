import type { Recipe } from '@/data/recipes';
import type { MealRole } from '@/data/mealComposition';
import type { Translate } from '@/features/i18n/I18nContext';

type HomeMealItem = Pick<Recipe, 'slug' | 'name'> & { mealRole?: MealRole };

export function resolveHomeMealRecipes(slugs: string[], catalog: Recipe[]): Recipe[] {
  const bySlug = new Map(catalog.map((recipe) => [recipe.slug, recipe]));
  return [...new Set(slugs)].flatMap((slug) => {
    const recipe = bySlug.get(slug);
    return recipe ? [recipe] : [];
  });
}

export function describeHomeMeal(
  items: HomeMealItem[],
  translate: Translate,
  locale: string,
): string {
  if (!items.length) return '';

  const main = items.find((item) => item.mealRole === 'main');
  const soup = items.find((item) => item.mealRole === 'soup');
  const vegetable = items.find((item) => item.mealRole === 'vegetable');
  if (main && soup && vegetable) {
    return translate('Món chính {main}, canh {soup} và rau {vegetable}, tròn vị bữa cơm.', {
      main: main.name,
      soup: soup.name,
      vegetable: vegetable.name,
    });
  }

  const dishes = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
    items.map((recipe) => recipe.name),
  );
  const signature = items
    .map((recipe) => recipe.slug)
    .sort((left, right) => left.localeCompare(right))
    .join('|');
  const variant =
    Array.from(signature).reduce((sum, character) => sum + character.charCodeAt(0), 0) % 4;
  const summaries = [
    translate('Mâm gồm {dishes}, đủ vị bữa cơm.', { dishes }),
    translate('{dishes} tạo mâm cơm hài hòa.', { dishes }),
    translate('Kết hợp {dishes}, vừa đủ vị nhà.', { dishes }),
    translate('Dọn {dishes}, tròn vị bữa cơm.', { dishes }),
  ];
  return `${summaries[variant]!}.`;
}
