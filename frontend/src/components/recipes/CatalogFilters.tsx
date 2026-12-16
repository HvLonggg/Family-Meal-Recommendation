import { useId, useState } from 'react';

import { AppIcon } from '@/components/common/AppIcon';
import type { CatalogFacetOption, CatalogIngredientGroup } from '@/data/recipeCatalogFilters';
import { useI18n } from '@/features/i18n/I18nContext';
import './CatalogFilters.css';

interface CatalogFiltersProps {
  ingredientGroups: CatalogIngredientGroup[];
  methodOptions: CatalogFacetOption[];
  ingredients: string[];
  methods: string[];
  region: string;
  fitMe: boolean;
  canPersonalize: boolean;
  onToggleFacet: (key: 'ingredients' | 'methods', id: string) => void;
  onRegionChange: (value: string) => void;
  onFitChange: () => void;
  onClear: () => void;
}

function FacetGroup({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: CatalogFacetOption[];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const visible = options.filter(
    (option, index) => expanded || index < 6 || selected.includes(option.id),
  );
  const hiddenCount = options.length - visible.length;
  if (!options.length) return null;

  return (
    <fieldset className="catalog-filters__group">
      <legend>{t(label)}</legend>
      <div className="catalog-filters__options" id={id}>
        {visible.map((option) => (
          <button
            aria-pressed={selected.includes(option.id)}
            className="catalog-filters__chip"
            key={option.id}
            onClick={() => onToggle(option.id)}
            type="button"
          >
            <AppIcon name={selected.includes(option.id) ? 'check' : 'plus'} size={16} />
            {t(option.label)}
          </button>
        ))}
      </div>
      {expanded || hiddenCount > 0 ? (
        <button
          aria-controls={id}
          aria-expanded={expanded}
          aria-label={t(expanded ? 'Thu gọn {group}' : 'Xem thêm {group}', { group: t(label) })}
          className="catalog-filters__more"
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {expanded ? t('Thu gọn') : t('Xem thêm ({count})', { count: hiddenCount })}
          <AppIcon name="chevron" size={16} />
        </button>
      ) : null}
    </fieldset>
  );
}

function QuickFacetGroup({
  group,
  selected,
  onToggle,
  limit,
}: {
  group: { id: string; label: string; options: CatalogFacetOption[] };
  selected: string[];
  onToggle: (id: string) => void;
  limit: number;
}) {
  const { t } = useI18n();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const priority =
    group.id === 'protein'
      ? ['pork', 'chicken', 'duck', 'muscovy', 'goose', 'fish', 'seafood', 'shrimp', 'beef']
      : [];
  const options = [...group.options].sort((a, b) => {
    const left = priority.indexOf(a.id);
    const right = priority.indexOf(b.id);
    const leftRank = left < 0 ? Number.MAX_SAFE_INTEGER : left;
    const rightRank = right < 0 ? Number.MAX_SAFE_INTEGER : right;
    return leftRank - rightRank;
  });
  const visibleOptions = expanded
    ? options
    : options.filter((option, index) => index < limit || selected.includes(option.id));
  const hiddenCount = options.length - visibleOptions.length;

  if (!options.length) return null;

  return (
    <div
      aria-label={t(group.label)}
      className="catalog-filters__quick-group"
      role="group"
    >
      <span className="catalog-filters__quick-label">{t(group.label)}</span>
      <div className="catalog-filters__quick-options" id={id}>
        {visibleOptions.map((option) => (
          <button
            aria-pressed={selected.includes(option.id)}
            className="catalog-filters__quick-chip"
            key={option.id}
            onClick={() => onToggle(option.id)}
            type="button"
          >
            <AppIcon name={selected.includes(option.id) ? 'check' : 'plus'} size={15} />
            <span className="catalog-filters__quick-chip-label">{t(option.label)}</span>
          </button>
        ))}
        {hiddenCount > 0 || expanded ? (
          <button
            aria-controls={id}
            aria-expanded={expanded}
            className="catalog-filters__quick-more"
            onClick={() => setExpanded((current) => !current)}
            type="button"
          >
            {expanded ? t('Thu gọn') : t('Xem thêm ({count})', { count: hiddenCount })}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function CatalogFilters({
  ingredientGroups,
  methodOptions,
  ingredients,
  methods,
  region,
  fitMe,
  canPersonalize,
  onToggleFacet,
  onRegionChange,
  onFitChange,
  onClear,
}: CatalogFiltersProps) {
  const { t } = useI18n();
  const id = useId();
  const activeId = useId();
  const quickId = useId();
  const [open, setOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [showAllActive, setShowAllActive] = useState(false);
  const ingredientOptions = ingredientGroups.flatMap(({ options }) => options);
  const active = [
    ...ingredientOptions
      .filter(({ id: optionId }) => ingredients.includes(optionId))
      .map((option) => ({
        ...option,
        key: `ingredients-${option.id}`,
        remove: () => onToggleFacet('ingredients', option.id),
      })),
    ...methodOptions
      .filter(({ id: optionId }) => methods.includes(optionId))
      .map((option) => ({
        ...option,
        key: `methods-${option.id}`,
        remove: () => onToggleFacet('methods', option.id),
      })),
    ...(region !== 'Tất cả'
      ? [{ key: 'region', label: region, remove: () => onRegionChange('Tất cả') }]
      : []),
    ...(fitMe && canPersonalize
      ? [{ key: 'fit', label: 'Hợp chế độ ăn của tôi', remove: onFitChange }]
      : []),
  ];
  const count = active.length;

  return (
    <section className="catalog-filters" aria-label={t('Bộ lọc món ăn')}>
      <div className="catalog-filters__toolbar">
        <button
          aria-controls={id}
          aria-expanded={open}
          className="catalog-filters__toggle"
          onClick={() => setOpen(!open)}
          type="button"
        >
          <AppIcon name="settings" size={16} />
          {t(open ? 'Ẩn bộ lọc' : 'Bộ lọc')}
          {count > 0 ? <span className="catalog-filters__count">{count}</span> : null}
          <AppIcon name="chevron" size={16} />
        </button>
        {count > 0 ? (
          <button className="catalog-filters__clear" onClick={onClear} type="button">
            {t('Xóa bộ lọc ({count})', { count })}
          </button>
        ) : null}
      </div>
      <button
        aria-controls={quickId}
        aria-expanded={quickOpen}
        className="catalog-filters__quick-toggle"
        onClick={() => setQuickOpen((current) => !current)}
        type="button"
      >
        <span>{t('Bộ lọc nhanh')}</span>
        {ingredients.length + methods.length > 0 ? (
          <span className="catalog-filters__count">{ingredients.length + methods.length}</span>
        ) : null}
        <AppIcon name="chevron" size={16} />
      </button>
      <div
        aria-label={t('Bộ lọc nhanh')}
        className="catalog-filters__quick"
        data-compact-collapsed={!quickOpen}
        id={quickId}
        role="group"
      >
        {ingredientGroups.map((group) => (
          <QuickFacetGroup
            group={group}
            key={group.id}
            limit={group.id === 'protein' ? 9 : 5}
            onToggle={(value) => onToggleFacet('ingredients', value)}
            selected={ingredients}
          />
        ))}
        <QuickFacetGroup
          group={{ id: 'methods', label: 'Cách chế biến', options: methodOptions }}
          limit={5}
          onToggle={(value) => onToggleFacet('methods', value)}
          selected={methods}
        />
      </div>
      {count > 0 ? (
        <div className="catalog-filters__active" aria-label={t('Bộ lọc đang chọn')} role="group">
          <div className="catalog-filters__options" id={activeId}>
            {active.slice(0, showAllActive ? undefined : 3).map((option) => (
              <button
                aria-label={t('Bỏ lọc {label}', { label: t(option.label) })}
                className="catalog-filters__chip catalog-filters__chip--active"
                key={option.key}
                onClick={option.remove}
                type="button"
              >
                {t(option.label)}
                <AppIcon name="close" size={16} />
              </button>
            ))}
          </div>
          {count > 3 ? (
            <button
              aria-controls={activeId}
              aria-expanded={showAllActive}
              aria-label={t(showAllActive ? 'Thu gọn bộ lọc đã chọn' : 'Xem thêm bộ lọc đã chọn')}
              className="catalog-filters__more"
              onClick={() => setShowAllActive(!showAllActive)}
              type="button"
            >
              {showAllActive ? t('Thu gọn') : t('Xem thêm ({count})', { count: count - 3 })}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="catalog-filters__body" hidden={!open} id={id}>
        <p className="catalog-filters__hint">
          {t('Trong cùng nhóm khớp một lựa chọn; các nhóm kết hợp với nhau.')}
        </p>
        <fieldset className="catalog-filters__group">
          <legend>{t('Vùng miền')}</legend>
          <div className="catalog-filters__options">
            {['Tất cả', 'Bắc', 'Trung', 'Nam', 'Ba miền'].map((item) => (
              <button
                aria-pressed={region === item}
                className="catalog-filters__chip"
                key={item}
                onClick={() => onRegionChange(item)}
                type="button"
              >
                {t(item)}
              </button>
            ))}
          </div>
        </fieldset>
        {ingredientGroups.map((group) => (
          <FacetGroup
            key={group.id}
            label={group.label}
            options={group.options}
            selected={ingredients}
            onToggle={(value) => onToggleFacet('ingredients', value)}
          />
        ))}
        <FacetGroup
          label="Cách chế biến"
          options={methodOptions}
          selected={methods}
          onToggle={(value) => onToggleFacet('methods', value)}
        />
        {canPersonalize ? (
          <fieldset className="catalog-filters__group">
            <legend>{t('Cá nhân hóa')}</legend>
            <button
              aria-pressed={fitMe}
              className="catalog-filters__chip"
              onClick={onFitChange}
              type="button"
            >
              <AppIcon name={fitMe ? 'check' : 'plus'} size={16} />
              {t('Hợp chế độ ăn của tôi')}
            </button>
          </fieldset>
        ) : null}
      </div>
    </section>
  );
}
