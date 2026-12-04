import type { Recipe } from '@/data/recipes';
import { normalizeSearchText } from '@/lib/search';

export function isVegetarianRecipe(recipe: Recipe) {
  return (
    recipe.category === 'Món chay' ||
    recipe.tags.some((tag) => /^(mon chay|chay|vegetarian|vegan)$/.test(normalizeSearchText(tag)))
  );
}

export function isVegetableDish(recipe: Recipe) {
  const name = normalizeSearchText(recipe.slug);
  if (/\b(nhoi|cuon)\b/.test(name)) return recipe.category === 'Món rau';
  return (
    recipe.category === 'Món rau' ||
    (/^(rau|cai|bap cai|bong|hoa thien ly|su su|su hao|mong toi|ngon|dot|bau|bi|muop|kho qua|muop dang|mang|nam|dau que|dau dua|dau bap|dau rong|ca tim|ca chua|cu sen|cu cai|bon bon|ngo non|bap non|dua leo|dua chuot|dua gang|mang tay|sup lo|rong bien|khoai|cu)( |$)/.test(
      name,
    ) &&
      /\b(xao|luoc|hap|tron|nuong|goi|nom|salad)\b/.test(name))
  );
}

export function isSoupDish(recipe: Recipe) {
  return (
    recipe.category === 'Món canh' || /^(canh|sup|soup)( |$)/.test(normalizeSearchText(recipe.slug))
  );
}

function isProteinLedDish(recipe: Recipe) {
  const name = normalizeSearchText(recipe.slug || recipe.name);
  return /^(thit( |$)|suon( |$)|ga( |$)|vit( |$)|ngan( |$)|ngong( |$)|bo( |$)|tom( |$)|tep( |$)|muc( |$)|cua( |$)|ghe( |$)|ngheu( |$)|ngao( |$)|hau( |$)|bach tuoc( |$)|oc( |$)|luon( |$)|trung( |$)|gio( |$)|cha ca( |$)|ca (?!chua|tim|rot|phao)|(?:goi|nom) (?:ca|sua|tom|muc|hai san|bo|thit|ga|vit|tai)( |$))/u.test(
    name,
  );
}

export function getCatalogCategory(recipe: Recipe): Recipe['category'] {
  if (recipe.category === 'Món chay') return 'Món chay';
  if (isSoupDish(recipe)) return 'Món canh';
  if (recipe.category === 'Món ăn kèm' && isProteinLedDish(recipe)) return 'Món mặn';
  if (recipe.category === 'Món rau' && isProteinLedDish(recipe)) return 'Món mặn';
  if (recipe.category === 'Món mặn' && isVegetableDish(recipe)) return 'Món rau';
  if (recipe.category === 'Món rau') return 'Món rau';
  if (isVegetarianRecipe(recipe)) return 'Món chay';
  return recipe.category;
}
