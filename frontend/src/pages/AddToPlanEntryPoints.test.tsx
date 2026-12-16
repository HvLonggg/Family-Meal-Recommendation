import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addPlanItem, addPlanMeal, getPlanItems, getVegetarianDays } from '@/data/plannerApi';
import { getRecipeCatalog } from '@/data/recipes';
import { DEFAULT_PREFERENCES } from '@/features/account/preferences';
import type { UserPreferences } from '@/features/auth/types';
import { I18nProvider } from '@/features/i18n/I18nContext';
import { MealSetsPage } from '@/pages/MealSetsPage';
import { RecipeDetailPage } from '@/pages/RecipeDetailPage';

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

function renderPage(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<RecipeDetailPage />} path="/recipes/:slug" />
            <Route element={<MealSetsPage />} path="/meal-sets" />
            <Route element={<p>TRANG KẾ HOẠCH</p>} path="/planner" />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // Thứ Tư 16/12/2026, 12:00 giờ Việt Nam.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T05:00:00Z'));
  authState.guest = false;
  mockUser.preferences = { ...DEFAULT_PREFERENCES, computed_servings: 5 };
  window.localStorage.clear();
  // Các truy vấn phụ của trang món (yêu thích, số lần đã nấu) chỉ cần trả về rỗng.
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
  );
  vi.mocked(getPlanItems).mockResolvedValue([]);
  vi.mocked(getVegetarianDays).mockResolvedValue([]);
  vi.mocked(addPlanItem).mockResolvedValue({} as never);
  vi.mocked(addPlanMeal).mockImplementation((payload) =>
    Promise.resolve({ items: payload.recipe_slugs.map(() => ({}) as never), already_planned: 0 }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('add to plan entry points', () => {
  it('recipe page opens the week dialog in place and saves one dish', async () => {
    const recipe = getRecipeCatalog()[0]!;
    renderPage(`/recipes/${recipe.slug}`);

    expect(screen.queryByRole('link', { name: /Thêm vào kế hoạch/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Thêm vào kế hoạch/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Thêm vào kế hoạch' });
    expect(screen.queryByText('TRANG KẾ HOẠCH')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(recipe.name);
    expect(dialog.querySelectorAll('[data-day]')).toHaveLength(7);
    // Khẩu phần theo thiết lập gia đình (5), như bộ chỉnh khẩu phần trên trang món.
    expect(within(dialog).getByText('5 người')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    await waitFor(() => expect(addPlanItem).toHaveBeenCalledTimes(1));
    expect(addPlanItem).toHaveBeenCalledWith({
      recipe_slug: recipe.slug,
      plan_date: '2026-12-16',
      meal_type: 'lunch',
      servings: 5,
    });
    expect(await screen.findByRole('link', { name: 'Xem kế hoạch' })).toHaveAttribute(
      'href',
      '/planner',
    );
    expect(screen.queryByText('TRANG KẾ HOẠCH')).not.toBeInTheDocument();
    // Đóng hộp thoại xong vẫn ở lại trang món.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(recipe.name);
  });

  it('meal sets page opens the dialog for the whole meal and saves it as dinner', async () => {
    const { container } = renderPage('/meal-sets');

    expect(container.querySelector('a[href^="/planner"]')).toBeNull();
    const [button] = screen.getAllByRole('button', { name: /Thêm cả mâm vào kế hoạch/ });
    const card = button!.closest('article')!;
    const slugs = [...card.querySelectorAll('a[href^="/recipes/"]')].map((link) =>
      link.getAttribute('href')!.replace('/recipes/', ''),
    );
    expect(slugs.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(button!);

    const dialog = await screen.findByRole('dialog', { name: 'Thêm cả mâm vào kế hoạch' });
    expect(screen.queryByText('TRANG KẾ HOẠCH')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /bữa tối Thứ Tư, 16\/12/ })).toBeChecked();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));
    await waitFor(() => expect(addPlanMeal).toHaveBeenCalledTimes(1));
    expect(addPlanMeal).toHaveBeenCalledWith({
      recipe_slugs: slugs,
      plan_date: '2026-12-16',
      meal_type: 'dinner',
      servings: 5,
    });
    expect(await screen.findByRole('link', { name: 'Xem kế hoạch' })).toBeInTheDocument();
    expect(screen.getByText('Mâm cơm đủ vị, đỡ phải nghĩ')).toBeInTheDocument();
  });

  it('guests still stay on the page and are asked to sign in only when saving', async () => {
    authState.guest = true;
    renderPage('/meal-sets');

    fireEvent.click(screen.getAllByRole('button', { name: /Thêm cả mâm vào kế hoạch/ })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm cả mâm vào kế hoạch' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào kế hoạch' }));

    const login = await screen.findByRole('dialog', { name: 'Đăng nhập để tiếp tục' });
    const next = new URL(
      within(login).getByRole('link', { name: 'Đăng nhập' }).getAttribute('href')!,
      'http://localhost',
    ).searchParams.get('next');
    expect(next).toMatch(/^\/planner\?add=.+&date=2026-12-16&meal=dinner$/);
    expect(addPlanMeal).not.toHaveBeenCalled();
    expect(screen.queryByText('TRANG KẾ HOẠCH')).not.toBeInTheDocument();
  });
});
