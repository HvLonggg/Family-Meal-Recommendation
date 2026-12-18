import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddToPlanDialog } from '@/components/planner/AddToPlanDialog';
import {
  addPlanItem,
  addPlanMeal,
  getPlanItems,
  getVegetarianDays,
  type PlanItem,
  type PlannerMealType,
} from '@/data/plannerApi';
import type { Recipe } from '@/data/recipes';
import { DEFAULT_PREFERENCES } from '@/features/account/preferences';
import type { UserPreferences } from '@/features/auth/types';
import { formatWeekdayDate, isoToLocalDate } from '@/features/planner/plannerCalendar';
import { resetNetworkToastForTest } from '@/features/system/networkToastStore';

const { authState, mockUser } = vi.hoisted(() => ({
  authState: { guest: false },
  mockUser: {
    id: 'user-1',
    full_name: 'Nguyễn An',
    email: 'an@example.com',
    role: 'user',
    preferences: undefined as UserPreferences | undefined,
  },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    user: authState.guest ? null : mockUser,
    isLoading: false,
    updateUser: vi.fn(),
  }),
}));

vi.mock('@/data/plannerApi', async (importActual) => ({
  ...(await importActual<object>()),
  getPlanItems: vi.fn(),
  getVegetarianDays: vi.fn(),
  addPlanItem: vi.fn(),
  addPlanMeal: vi.fn(),
}));

// Thứ Tư 16/12/2026, 12:00 giờ Việt Nam: tuần Thứ Hai 14/12 → Chủ Nhật 20/12.
const NOW = new Date('2026-12-16T05:00:00Z');

function recipe(slug: string, name: string, category: Recipe['category'] = 'Món mặn') {
  return {
    slug,
    name,
    image: `/images/${slug}.jpg`,
    imageAlt: name,
    category,
    tags: [],
  } as unknown as Recipe;
}

const pho = recipe('pho-bo', 'Phở bò');
const dauHu = recipe('dau-hu-sot-ca', 'Đậu hũ sốt cà', 'Món chay');
const meal = [pho, recipe('canh-chua', 'Canh chua'), recipe('rau-muong', 'Rau muống xào')];

function planItem(
  slug: string,
  name: string,
  date: string,
  mealType: PlannerMealType,
  id = `${slug}-${date}-${mealType}`,
): PlanItem {
  return {
    id,
    plan_date: date,
    meal_type: mealType,
    servings: 2,
    completion_status: 'planned',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    recipe: {
      slug,
      name,
      image_path: `/images/${slug}.jpg`,
      image_alt: name,
      base_servings: 4,
      ingredients: [],
    },
  };
}

function savedItem(date: string, mealType: PlannerMealType) {
  return planItem('pho-bo', 'Phở bò', date, mealType);
}

function Harness({
  recipes,
  servings,
  onClose,
}: {
  recipes: Recipe[];
  servings?: number;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)} type="button">
        Mở lịch
      </button>
      <AddToPlanDialog
        onClose={() => {
          setOpen(false);
          onClose?.();
        }}
        open={open}
        recipes={recipes}
        servings={servings}
      />
    </>
  );
}

function renderDialog(props: Parameters<typeof Harness>[0] & { autoOpen?: boolean }) {
  const { autoOpen = true, ...dialogProps } = props;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Harness {...dialogProps} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const trigger = screen.getByRole('button', { name: 'Mở lịch' });
  if (autoOpen) fireEvent.click(trigger);
  return { ...view, trigger };
}

const dialogOf = (name = 'Thêm vào kế hoạch') => screen.findByRole('dialog', { name });
const dayLabel = (date: string) => formatWeekdayDate(isoToLocalDate(date), 'vi-VN');
const slotRadio = (dialog: HTMLElement, date: string, mealName: string) =>
  within(dialog).getByRole('radio', {
    name: `Thêm món vào ${mealName} ${dayLabel(date)}`,
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  authState.guest = false;
  mockUser.preferences = undefined;
  vi.mocked(getPlanItems).mockResolvedValue([]);
  vi.mocked(getVegetarianDays).mockResolvedValue([]);
  vi.mocked(addPlanItem).mockImplementation((payload) =>
    Promise.resolve(savedItem(payload.plan_date, payload.meal_type)),
  );
  vi.mocked(addPlanMeal).mockImplementation((payload) =>
    Promise.resolve({
      items: payload.recipe_slugs.map((slug) =>
        planItem(slug, slug, payload.plan_date, payload.meal_type),
      ),
      already_planned: 0,
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  resetNetworkToastForTest();
});

describe('AddToPlanDialog', () => {
  it('shows the current Monday–Sunday week with today highlighted and past days disabled', async () => {
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    const days = [...dialog.querySelectorAll<HTMLElement>('[data-day]')];
    expect(days.map((day) => day.dataset.day)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);
    const today = days[2]!;
    expect(today).toHaveClass('is-today');
    expect(within(today).getByText('Hôm nay')).toBeInTheDocument();
    expect(days.filter((day) => day.classList.contains('is-today'))).toHaveLength(1);

    for (const date of ['2026-12-14', '2026-12-15']) {
      expect(slotRadio(dialog, date, 'bữa trưa')).toBeDisabled();
    }
    expect(slotRadio(dialog, '2026-12-16', 'bữa sáng')).toBeEnabled();
    expect(slotRadio(dialog, '2026-12-20', 'bữa tối')).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Xem tuần trước' })).toBeDisabled();
  });

  it('defaults a single dish to the next meal today and a full meal set to dinner', async () => {
    const single = renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    expect(slotRadio(dialog, '2026-12-16', 'bữa trưa')).toBeChecked();
    single.unmount();

    renderDialog({ recipes: meal });
    const setDialog = await dialogOf('Thêm cả mâm vào kế hoạch');
    expect(slotRadio(setDialog, '2026-12-16', 'bữa tối')).toBeChecked();
  });

  it('shows what is already planned in each meal from the shared planner query', async () => {
    vi.mocked(getPlanItems).mockResolvedValue([
      planItem('bun-cha', 'Bún chả', '2026-12-18', 'lunch'),
      planItem('goi-cuon', 'Gỏi cuốn', '2026-12-18', 'dinner'),
      planItem('canh-bi', 'Canh bí', '2026-12-18', 'dinner'),
      planItem('ca-kho', 'Cá kho', '2026-12-18', 'dinner'),
    ]);
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    await waitFor(() => expect(within(dialog).getByText('Bún chả')).toBeInTheDocument());
    expect(getPlanItems).toHaveBeenCalledWith('2026-12-14', '2026-12-20', expect.anything());
    const friday = dialog.querySelector<HTMLElement>('[data-day="2026-12-18"]')!;
    // Bữa tối có 3 món: hiện món đầu và chip "+2 món".
    expect(within(friday).getByText('Gỏi cuốn')).toBeInTheDocument();
    expect(within(friday).getByText('+2 món')).toBeInTheDocument();
    expect(
      slotRadio(dialog, '2026-12-18', 'bữa tối').getAttribute('aria-describedby'),
    ).toBeTruthy();
  });

  it('saves a single dish with addPlanItem for the picked day and meal, then shows a notice', async () => {
    const onClose = vi.fn();
    renderDialog({ recipes: [pho], servings: 3, onClose });
    const dialog = await dialogOf();

    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tăng khẩu phần' }));
    expect(within(dialog).getByText('4 người')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));

    await waitFor(() => expect(addPlanItem).toHaveBeenCalledTimes(1));
    expect(addPlanItem).toHaveBeenCalledWith({
      recipe_slug: 'pho-bo',
      plan_date: '2026-12-18',
      meal_type: 'dinner',
      servings: 4,
    });
    expect(addPlanMeal).not.toHaveBeenCalled();

    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent(`Đã thêm vào ${dayLabel('2026-12-18')} · Bữa tối`);
    expect(within(toast).getByRole('link', { name: 'Xem kế hoạch' })).toHaveAttribute(
      'href',
      '/planner',
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('uses the household servings when the page does not pass any', async () => {
    mockUser.preferences = { ...DEFAULT_PREFERENCES, computed_servings: 6 };
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    expect(within(dialog).getByText('6 người')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    await waitFor(() => expect(addPlanItem).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addPlanItem).mock.calls[0]![0]).toMatchObject({
      plan_date: '2026-12-16',
      meal_type: 'lunch',
      servings: 6,
    });
  });

  it('saves a meal set with addPlanMeal and reports dishes that were already planned', async () => {
    vi.mocked(addPlanMeal).mockResolvedValue({
      items: [savedItem('2026-12-19', 'dinner'), savedItem('2026-12-19', 'dinner')],
      already_planned: 1,
    });
    renderDialog({ recipes: meal, servings: 4 });
    const dialog = await dialogOf('Thêm cả mâm vào kế hoạch');

    fireEvent.click(slotRadio(dialog, '2026-12-19', 'bữa tối'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));

    await waitFor(() => expect(addPlanMeal).toHaveBeenCalledTimes(1));
    expect(addPlanMeal).toHaveBeenCalledWith({
      recipe_slugs: ['pho-bo', 'canh-chua', 'rau-muong'],
      plan_date: '2026-12-19',
      meal_type: 'dinner',
      servings: 4,
    });
    expect(addPlanItem).not.toHaveBeenCalled();
    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent(`Đã thêm vào ${dayLabel('2026-12-19')} · Bữa tối`);
    expect(toast).toHaveTextContent('1 món đã có sẵn nên không thêm lại.');
  });

  it('browses to the next week and saves into it', async () => {
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Xem tuần tiếp theo' }));
    await waitFor(() =>
      expect(getPlanItems).toHaveBeenCalledWith('2026-12-21', '2026-12-27', expect.anything()),
    );
    expect(within(dialog).getByRole('button', { name: 'Xem tuần trước' })).toBeEnabled();
    expect(dialog.querySelector('[data-day="2026-12-21"]')).toHaveClass('add-plan__day');
    expect(dialog.querySelector('.is-past')).toBeNull();

    fireEvent.click(slotRadio(dialog, '2026-12-21', 'bữa sáng'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    await waitFor(() => expect(addPlanItem).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addPlanItem).mock.calls[0]![0]).toMatchObject({
      plan_date: '2026-12-21',
      meal_type: 'breakfast',
    });
  });

  it('blocks non-vegetarian dishes on a vegetarian day with a clear message', async () => {
    vi.mocked(getVegetarianDays).mockResolvedValue([{ day: '2026-12-18', is_vegetarian: true }]);
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    await waitFor(() =>
      expect(dialog.querySelector('[data-day="2026-12-18"]')).toHaveClass('is-vegetarian'),
    );

    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Ngày ăn chay chỉ nhận món chay');
    expect(alert).toHaveTextContent('Phở bò');
    const confirm = within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(addPlanItem).not.toHaveBeenCalled();

    // Chọn ngày thường thì lưu được.
    fireEvent.click(slotRadio(dialog, '2026-12-17', 'bữa tối'));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(confirm).toBeEnabled();
  });

  it('marks fixed vegetarian days by the lunar calendar when the user uses it', async () => {
    // 18/12/2026 là mùng 10 tháng 11 âm lịch: ngày chọn "10" trùng khi dùng âm lịch.
    mockUser.preferences = {
      ...DEFAULT_PREFERENCES,
      calendar_mode: 'lunar',
      vegetarian_month_days: [10],
    };
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    await waitFor(() =>
      expect(dialog.querySelector('[data-day="2026-12-18"]')).toHaveClass('is-vegetarian'),
    );
    expect(dialog.querySelector('[data-day="2026-12-17"]')).not.toHaveClass('is-vegetarian');
    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Phở bò');
  });

  it('reads the same chosen days as Gregorian days in solar mode', async () => {
    mockUser.preferences = {
      ...DEFAULT_PREFERENCES,
      calendar_mode: 'solar',
      vegetarian_month_days: [10],
    };
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    await screen.findByRole('dialog', { name: 'Thêm vào kế hoạch' });
    // Không ngày nào trong tuần 14–20/12 là ngày 10 dương lịch.
    await waitFor(() => expect(dialog.querySelector('[data-day="2026-12-18"]')).not.toBeNull());
    expect(dialog.querySelector('.is-vegetarian')).toBeNull();
    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('allows a vegetarian dish on a vegetarian day', async () => {
    vi.mocked(getVegetarianDays).mockResolvedValue([{ day: '2026-12-18', is_vegetarian: true }]);
    renderDialog({ recipes: [dauHu] });
    const dialog = await dialogOf();
    await waitFor(() =>
      expect(dialog.querySelector('[data-day="2026-12-18"]')).toHaveClass('is-vegetarian'),
    );

    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    await waitFor(() => expect(addPlanItem).toHaveBeenCalledTimes(1));
  });

  it('does not add a dish that is already in the chosen meal', async () => {
    vi.mocked(getPlanItems).mockResolvedValue([
      planItem('pho-bo', 'Phở bò', '2026-12-16', 'lunch'),
    ]);
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    const note = await within(dialog).findByText('Món này đã có trong bữa ăn đã chọn.');
    expect(note).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' })).toBeDisabled();
  });

  it('shows the server error and keeps the dialog open when saving fails', async () => {
    vi.mocked(addPlanItem).mockRejectedValue(new Error('boom'));
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' })).toBeEnabled();
  });

  it('asks guests to sign in and returns them to the planner with their dish and slot', async () => {
    authState.guest = true;
    const onClose = vi.fn();
    renderDialog({ recipes: [pho], onClose });
    const dialog = await dialogOf();

    fireEvent.click(slotRadio(dialog, '2026-12-18', 'bữa tối'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));

    const login = await screen.findByRole('dialog', { name: 'Đăng nhập để tiếp tục' });
    expect(screen.queryByRole('dialog', { name: 'Thêm vào kế hoạch' })).not.toBeInTheDocument();
    const href = within(login).getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')!;
    const next = new URL(href, 'http://localhost').searchParams.get('next');
    expect(next).toBe('/planner?add=pho-bo&date=2026-12-18&meal=dinner');
    expect(addPlanItem).not.toHaveBeenCalled();
    expect(getPlanItems).not.toHaveBeenCalled();

    fireEvent.click(within(login).getByRole('button', { name: 'Để sau, tiếp tục xem' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refuses to save while offline', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    expect(addPlanItem).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Thêm vào kế hoạch' })).toBeInTheDocument();
  });

  it('closes on Escape and the close button, and returns focus to the opener', async () => {
    const { trigger } = renderDialog({ recipes: [pho], autoOpen: false });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await dialogOf();
    await waitFor(() => expect(slotRadio(dialog, '2026-12-16', 'bữa trưa')).toHaveFocus());

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const reopened = await dialogOf();
    fireEvent.click(within(reopened).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps Tab inside the dialog', async () => {
    renderDialog({ recipes: [pho] });
    const dialog = await dialogOf();
    const confirm = within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' });

    confirm.focus();
    act(() => {
      fireEvent.keyDown(confirm, { key: 'Tab' });
    });
    expect(within(dialog).getByRole('button', { name: 'Đóng' })).toHaveFocus();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
  });
});
