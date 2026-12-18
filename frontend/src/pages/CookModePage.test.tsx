import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getRecipe } from '@/data/recipes';
import type { ChatPayload } from '@/features/assistant/assistantApi';
import type { CompanionReply, CompanionRequest } from '@/features/cooking/cookingApi';
import { CLOSING, setVoiceRandom } from '@/features/cooking/cookScript';
import { I18nProvider } from '@/features/i18n/I18nContext';
import type { ConversationDeps } from '@/features/voice/conversation';
import type * as VoiceHook from '@/features/voice/useVoiceConversation';
import type { RecognitionLike, RecognitionResultEvent } from '@/features/voice/recognition';
import type { SpeakHandle, SpeakOptions, SpeakResult } from '@/features/voice/ttsEngine';
import { CookModePage } from '@/pages/CookModePage';

const api = vi.hoisted(() => ({
  logCooked: vi.fn(),
  getServerTimers: vi.fn(),
  saveServerTimer: vi.fn(),
  updateServerTimer: vi.fn(),
  getPushConfig: vi.fn(),
  savePushSubscription: vi.fn(),
  askCompanion: vi.fn(),
}));
const assistant = vi.hoisted(() => ({
  sendAssistantMessage: vi.fn(),
  streamAssistantMessage: vi.fn(),
}));
// Bộ máy giọng nói thật (VoiceConversation) chạy trên micro/giọng đọc giả; chốt lượt nhanh cho test.
const harness = vi.hoisted(() => ({ deps: null as ConversationDeps | null }));

vi.mock('@/features/cooking/cookingApi', async (importActual) => ({
  ...(await importActual<object>()),
  ...api,
}));
vi.mock('@/features/assistant/assistantApi', async (importActual) => ({
  ...(await importActual<object>()),
  ...assistant,
}));
vi.mock('@/features/voice/useVoiceConversation', async (importActual) => {
  const actual = await importActual<typeof VoiceHook>();
  return {
    ...actual,
    useVoiceConversation: (options: Parameters<typeof actual.useVoiceConversation>[0]) =>
      actual.useVoiceConversation(
        { ...options, silenceMs: 20, fillerSilenceMs: 20, interimSilenceMs: 20 },
        harness.deps!,
      ),
  };
});
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/features/account/preferences', async (importActual) => ({
  ...(await importActual<object>()),
  useUserPreferences: () => ({
    isPersonal: false,
    preferences: { computed_servings: 4 },
    user: { id: 'user-1' },
  }),
}));

const PLAN_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const recipe = getRecipe('canh-chua-ca')!;
const otherRecipe = getRecipe('rau-muong-xao-toi')!;

// Đổi món khi đang ở chế độ vào bếp (giống mở món khác từ thông báo/trợ lý).
function NavProbe() {
  const navigate = useNavigate();
  return (
    <button hidden onClick={() => void navigate('/cook?dish=rau-muong-xao-toi:2')} type="button">
      test-switch-dish
    </button>
  );
}

// --- Micro và giọng đọc giả ----------------------------------------------------------------
class FakeRecognition implements RecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((event: RecognitionResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  running = false;
  results: { transcript: string; isFinal: boolean }[] = [];
  start() {
    this.running = true;
  }
  stop() {
    this.running = false;
  }
  abort() {
    this.running = false;
  }
  emit(transcript: string, isFinal: boolean) {
    const last = this.results.at(-1);
    if (last && !last.isFinal) Object.assign(last, { transcript, isFinal });
    else this.results.push({ transcript, isFinal });
    const results = this.results.map((item) =>
      Object.assign([{ transcript: item.transcript }], { isFinal: item.isFinal }),
    );
    this.onresult?.({ resultIndex: 0, results });
  }
}

let recognitions: FakeRecognition[] = [];
let spoken: string[] = [];
let speeches: { text: string; finish: (result?: SpeakResult) => void }[] = [];
let holdSpeech = false;
const ttsCancel = vi.fn();

function fakeDeps(): ConversationDeps {
  return {
    createRecognition: () => {
      const recognition = new FakeRecognition();
      recognitions.push(recognition);
      return recognition;
    },
    tts: {
      speak: (text: string, options: SpeakOptions = {}): SpeakHandle => {
        if (options.interrupt !== false) for (const item of speeches) item.finish('cancelled');
        let finish: (result?: SpeakResult) => void = () => undefined;
        const done = new Promise<SpeakResult>((resolve) => {
          finish = (result = 'done') => resolve(result);
        });
        speeches.push({ text, finish });
        spoken.push(text);
        if (!holdSpeech) window.setTimeout(() => finish('done'), 0);
        return {
          id: `s${spoken.length}`,
          spokenText: text,
          done,
          cancel: () => finish('cancelled'),
        };
      },
      cancel: () => {
        ttsCancel();
        for (const item of speeches) item.finish('cancelled');
      },
    },
    isOnline: () => true,
  };
}

const listening = (): FakeRecognition | null => {
  for (let index = recognitions.length - 1; index >= 0; index -= 1) {
    if (recognitions[index]!.running) return recognitions[index]!;
  }
  return null;
};

/** Người dùng nói một câu vào micro (đợi micro mở, nói, chờ chốt lượt). */
async function userSays(text: string) {
  await waitFor(() => expect(listening()).not.toBeNull());
  spoken = [];
  act(() => {
    listening()!.emit(text, true);
  });
}

const lastSpeech = () => spoken.join(' ');

const companion = (
  reply: string,
  type: CompanionReply['action']['type'],
  action: Partial<CompanionReply['action']> = {},
): CompanionReply => ({
  handled: true,
  reply,
  action: { type, seconds: null, step: null, label: null, ...action },
  off_topic: false,
});

function dragonReply(content: string) {
  return {
    conversation_id: 'conv-1',
    title: null,
    user_message: { id: 'u1', role: 'user', content: '' },
    reply: { id: 'a1', role: 'assistant', content },
  };
}

function renderCook(path = `/cook?dish=canh-chua-ca:2:${PLAN_ID}`) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <NavProbe />
          <Routes>
            <Route element={<CookModePage />} path="/cook" />
            <Route element={<p>planner page</p>} path="/planner" />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

/** Gõ một câu cho Chú Rồng (mở ô gõ nếu chưa mở). */
async function typeToDragon(text: string) {
  // Chờ (không lấy ngay) vì khi chạy song song trên CI máy chậm, dock có thể chưa vẽ xong.
  if (!screen.queryByLabelText('Nói với Chú Rồng')) {
    fireEvent.click(await screen.findByRole('button', { name: 'Gõ câu hỏi' }));
  }
  fireEvent.change(await screen.findByLabelText('Nói với Chú Rồng'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi cho Chú Rồng' }));
}

const ingredientsHeading = () =>
  screen.getByRole('heading', { name: 'Chuẩn bị nguyên liệu cho 2 người' });
const buddy = () => screen.getByRole('region', { name: 'Chú Rồng phụ bếp' });

beforeEach(() => {
  vi.clearAllMocks();
  recognitions = [];
  spoken = [];
  speeches = [];
  holdSpeech = false;
  harness.deps = fakeDeps();
  setVoiceRandom(() => 0);
  api.getServerTimers.mockResolvedValue([]);
  api.saveServerTimer.mockResolvedValue({});
  api.updateServerTimer.mockResolvedValue({});
  api.logCooked.mockResolvedValue({ id: 'log-1' });
  // Không để lời trả lời "Once" của test trước rơi sang test sau.
  api.askCompanion.mockReset();
  assistant.sendAssistantMessage.mockReset();
  assistant.streamAssistantMessage.mockReset();
  api.askCompanion.mockResolvedValue(companion('', 'none'));
  assistant.streamAssistantMessage.mockImplementation(
    (_payload: ChatPayload, { onDelta }: { onDelta: (text: string) => void }) => {
      onDelta('Dùng thêm cà chua ');
      onDelta('và dứa cho vị chua dịu nhé.');
      return Promise.resolve(dragonReply('Dùng thêm cà chua và dứa cho vị chua dịu nhé.'));
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVoiceRandom();
  localStorage.clear();
});

describe('CookModePage', () => {
  it('shows one calm step at a time and walks through every step with buttons', async () => {
    renderCook();
    expect(screen.getByRole('heading', { name: recipe.name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    expect(ingredientsHeading()).toBeInTheDocument();
    // Bố cục: thanh tiến độ, khung Chú Rồng với nút "Trò chuyện", nút bước lớn; thao tác phụ ẩn.
    expect(screen.getByRole('progressbar', { name: 'Tiến độ nấu' })).toBeInTheDocument();
    expect(within(buddy()).getByRole('button', { name: 'Trò chuyện' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('navigation', { name: 'Điều khiển bước' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Hẹn giờ (phút)')).not.toBeInTheDocument();

    const steps = recipe.preparation.length + recipe.cooking.length;
    for (let index = 0; index <= steps; index += 1) {
      fireEvent.click(screen.getByRole('button', { name: /Xong, bước tiếp/ }));
    }
    expect(screen.getByText('Hoàn thiện món')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Hoàn thành/ }));

    expect(await screen.findByRole('heading', { name: 'Hoàn thành!' })).toBeInTheDocument();
    expect(api.logCooked).toHaveBeenCalledTimes(1);
    expect(api.logCooked).toHaveBeenCalledWith(
      expect.objectContaining({
        recipe_slug: 'canh-chua-ca',
        servings: 2,
        source: 'cook_mode',
        plan_item_id: PLAN_ID,
      }),
    );
    expect(screen.getByRole('link', { name: /Về kế hoạch/ })).toHaveAttribute('href', '/planner');
  });

  it('handles spoken commands locally and instantly, without the AI', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));

    // Bước đầu: giới thiệu món, mời làm rồi báo lại.
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));
    expect(lastSpeech()).toContain(CLOSING.vi);

    await userSays('xong rồi');
    await waitFor(() => expect(lastSpeech()).toContain('bước 1 trên'));
    expect(lastSpeech()).toContain(recipe.preparation[0]!.slice(0, 20));
    // Màn hình chỉ hiện bước một lần (chữ to), phụ đề không chép lại.
    expect(screen.getAllByText(recipe.preparation[0]!, { exact: false })).toHaveLength(1);

    // Chưa xong: đọc lại đúng bước đó, không chuyển bước.
    await userSays('chưa xong');
    await waitFor(() => expect(lastSpeech()).toContain(recipe.preparation[0]!.slice(0, 20)));
    expect(screen.getByRole('heading', { name: recipe.preparation[0] })).toBeInTheDocument();

    await userSays('báo thức nhắc tôi sau 10 phút');
    await waitFor(() => expect(lastSpeech()).toContain('10 phút'));
    expect(screen.getByText(/^(10:00|09:5\d)$/)).toBeInTheDocument();
    expect(api.saveServerTimer).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: 600, recipe_slug: 'canh-chua-ca' }),
    );

    await userSays('quay lại');
    await waitFor(() => expect(ingredientsHeading()).toBeInTheDocument());

    expect(api.askCompanion).not.toHaveBeenCalled();
    expect(assistant.streamAssistantMessage).not.toHaveBeenCalled();
  });

  it('varies its spoken confirmations instead of repeating the same phrase', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));
    const replies: string[] = [];
    for (const minutes of [3, 4, 6]) {
      await userSays(`hẹn giờ ${minutes} phút`);
      await waitFor(() => expect(lastSpeech()).toContain(`${minutes} phút`));
      replies.push(
        lastSpeech()
          .replace(/\d+ phút/, 'N phút')
          .replace(/cho .*$/, ''),
      );
    }
    expect(replies[0]).not.toBe(replies[1]);
    expect(replies[1]).not.toBe(replies[2]);
  });

  it('sends free questions to the dragon in voice mode with the recipe and step', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));
    await userSays('xong rồi');
    await waitFor(() => expect(lastSpeech()).toContain('bước 1 trên'));

    await userSays('Không có me thì thay bằng gì?');
    await waitFor(() => expect(lastSpeech()).toContain('Dùng thêm cà chua'));
    expect(assistant.streamAssistantMessage).toHaveBeenCalledTimes(1);
    const [payload] = assistant.streamAssistantMessage.mock.calls[0] as [ChatPayload];
    expect(payload).toMatchObject({
      message: 'Không có me thì thay bằng gì?',
      language: 'vi',
      mode: 'voice',
      context: { recipe_slug: 'canh-chua-ca', step_index: 0 },
    });
    // Câu hỏi rõ ràng đi thẳng tới Chú Rồng, không qua bước hiểu lệnh.
    expect(api.askCompanion).not.toHaveBeenCalled();
    await waitFor(() => expect(buddy()).toHaveTextContent('Dùng thêm cà chua và dứa'));
    expect(buddy()).toHaveTextContent('Không có me thì thay bằng gì?');

    // Gõ câu hỏi cũng vậy (trả lời một lần, đọc to).
    assistant.sendAssistantMessage.mockResolvedValueOnce(dragonReply('Lửa vừa thôi bạn nhé.'));
    spoken = [];
    await typeToDragon('Lửa to hay nhỏ vậy?');
    await waitFor(() => expect(lastSpeech()).toContain('Lửa vừa thôi'));
    expect(assistant.sendAssistantMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Lửa to hay nhỏ vậy?',
        mode: 'voice',
        context: { recipe_slug: 'canh-chua-ca', step_index: 0 },
        conversation_id: 'conv-1',
      }),
    );
  });

  it('lets the cooking buddy act on natural sentences and falls back offline', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));

    api.askCompanion.mockResolvedValueOnce(
      companion('Ok, mình canh 15 phút cho bạn nha!', 'set_timer', {
        seconds: 900,
        label: 'Ngâm me',
      }),
    );
    await userSays('nhắc mình khi ngâm me xong nhé');
    await waitFor(() => expect(lastSpeech()).toContain('canh 15 phút'));
    expect(screen.getByText('Ngâm me')).toBeInTheDocument();
    expect(api.saveServerTimer).toHaveBeenCalledWith(
      expect.objectContaining({ seconds: 900, label: 'Ngâm me' }),
    );
    const [request] = api.askCompanion.mock.calls[0] as [CompanionRequest];
    expect(request.utterance).toBe('nhắc mình khi ngâm me xong nhé');
    expect(request.recipe_name).toBe(recipe.name);
    expect(request.steps).toHaveLength(recipe.preparation.length + recipe.cooking.length + 2);
    expect(request.history.at(-1)).toEqual({
      role: 'user',
      content: 'nhắc mình khi ngâm me xong nhé',
    });

    api.askCompanion.mockResolvedValueOnce(companion('Giỏi quá!', 'next'));
    await userSays('ok mình chuẩn bị đủ đồ rồi đó');
    await waitFor(() => expect(lastSpeech()).toContain('Giỏi quá!'));
    expect(lastSpeech()).toContain('bước 1 trên');

    // AI tắt (handled=false): dùng bộ lệnh trên máy.
    api.askCompanion.mockResolvedValueOnce({ ...companion('', 'none'), handled: false });
    spoken = [];
    await typeToDragon('mình làm xong cái bước này rồi đó nha bạn');
    await waitFor(() => expect(lastSpeech()).toMatch(/bước 2/i));

    // Mất mạng: vẫn hiểu câu lệnh cơ bản.
    api.askCompanion.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await userSays('lúc nãy ồn quá, bạn đọc lại giúp mình bước đang làm với');
    await waitFor(() => expect(lastSpeech()).toContain(recipe.preparation[1]!.slice(0, 20)));
    expect(assistant.streamAssistantMessage).not.toHaveBeenCalled();
  });

  it('rings when a timer is due and lets the user snooze or confirm it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 'timer-a',
          label: 'Hầm xương',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 2000,
        },
        {
          id: 'timer-b',
          label: 'Ngâm me',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 2000,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    expect(screen.queryByText('Hết giờ!')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getAllByText('Hết giờ!')).toHaveLength(2);

    fireEvent.click(screen.getAllByRole('button', { name: '+5 phút' })[0]!);
    expect(api.updateServerTimer).toHaveBeenCalledWith('timer-a', 'snooze', 300);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/^0[45]:\d\d$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Xong rồi' }));
    expect(api.updateServerTimer).toHaveBeenCalledWith('timer-b', 'done');
    expect(screen.queryByText('Ngâm me')).not.toBeInTheDocument();
    expect(screen.queryByText('Hết giờ!')).not.toBeInTheDocument();
    // Tải lại trang vẫn còn chuông đang chạy (lưu theo mốc giờ tuyệt đối).
    expect(JSON.parse(localStorage.getItem('bep-viet-cook-timers')!)).toHaveLength(1);
  });

  it('announces a ringing timer after the current sentence instead of talking over it', async () => {
    holdSpeech = true;
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 'ring',
          label: 'Ngâm me',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 400,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await screen.findByRole('button', { name: 'Dừng nói ngay' });
    const stepSpeech = speeches.at(-1)!;
    expect(stepSpeech.text).toContain(recipe.name);

    expect(await screen.findByText('Hết giờ!', {}, { timeout: 3000 })).toBeInTheDocument();
    // Chuông kêu và hiện ngay trên phụ đề, nhưng chưa nói đè lên câu đang đọc.
    await waitFor(() => expect(buddy()).toHaveTextContent('Ngâm me'));
    expect(spoken.some((text) => text.includes('Ngâm me'))).toBe(false);

    act(() => stepSpeech.finish('done'));
    await waitFor(() => expect(spoken.at(-1)).toContain('Ngâm me'));
  });

  it('stops talking at once with the button, keeping timers, step and cook mode', async () => {
    holdSpeech = true;
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 't1',
          label: 'Hầm xương',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 600_000,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    const hush = await screen.findByRole('button', { name: 'Dừng nói ngay' });
    expect(hush).toHaveTextContent('Dừng nói');
    fireEvent.click(hush);
    expect(ttsCancel).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Dừng nói ngay' })).not.toBeInTheDocument(),
    );
    // Không đổi bước, không thoát chế độ nấu, chuông vẫn chạy.
    expect(ingredientsHeading()).toBeInTheDocument();
    expect(screen.getByText('Hầm xương')).toBeInTheDocument();
    expect(api.updateServerTimer).not.toHaveBeenCalled();
    // Rồng nghe tiếp ngay sau khi im.
    await waitFor(() => expect(buddy()).toHaveTextContent('Đang nghe…'));
    expect(listening()).not.toBeNull();
  });

  it('lets the user cut in with "dừng lại" while the dragon talks, ignoring other words', async () => {
    holdSpeech = true;
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await screen.findByRole('button', { name: 'Dừng nói ngay' });
    // Micro vẫn mở trong lúc nói nhưng chỉ chờ từ khóa dừng.
    await waitFor(() => expect(listening()).not.toBeNull());
    act(() => {
      listening()!.emit('xong rồi', false);
    });
    expect(screen.getByRole('button', { name: 'Dừng nói ngay' })).toBeInTheDocument();
    expect(ingredientsHeading()).toBeInTheDocument();

    act(() => {
      listening()!.emit('dừng lại', true);
    });
    expect(ttsCancel).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Dừng nói ngay' })).not.toBeInTheDocument(),
    );
    expect(ingredientsHeading()).toBeInTheDocument();
  });

  it('sets, adjusts, reports and cancels named timers by voice', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));

    await userSays('hẹn 10 phút luộc trứng và 25 phút hầm xương');
    await waitFor(() =>
      expect(lastSpeech()).toContain('10 phút cho Luộc trứng và 25 phút cho Hầm xương'),
    );
    expect(screen.getByText('Luộc trứng')).toBeInTheDocument();
    expect(screen.getByText('Hầm xương')).toBeInTheDocument();
    const bone = (api.saveServerTimer.mock.calls as [{ id: string; label: string }][])
      .map(([timer]) => timer)
      .find((timer) => timer.label === 'Hầm xương')!;

    await userSays('thêm 5 phút cho nồi xương');
    await waitFor(() => expect(lastSpeech()).toContain('5 phút cho Hầm xương, còn 30 phút'));
    expect(api.updateServerTimer).toHaveBeenLastCalledWith(
      bone.id,
      'snooze',
      expect.closeTo(1800, -1),
    );

    await userSays('nồi xương còn mấy phút');
    await waitFor(() => expect(lastSpeech()).toBe('Hầm xương: còn 30 phút.'));

    // Nhiều chuông mà không nói chuông nào: hỏi lại, không đoán khi hủy.
    await userSays('hủy hẹn giờ');
    await waitFor(() => expect(lastSpeech()).toContain('chuông nào: Luộc trứng, Hầm xương'));

    await userSays('bỏ chuông luộc trứng');
    await waitFor(() => expect(lastSpeech()).toContain('chuông Luộc trứng'));
    expect(screen.queryByText('Luộc trứng')).not.toBeInTheDocument();

    await userSays('bớt 3 phút');
    await waitFor(() => expect(lastSpeech()).toContain('3 phút cho Hầm xương, còn 27 phút'));

    await userSays('xóa hết hẹn giờ');
    await waitFor(() => expect(lastSpeech()).toContain('1 chuông'));
    expect(screen.queryByText('Hầm xương')).not.toBeInTheDocument();
    // Các lệnh này rõ ràng nên xử lý ngay trên máy, không gọi AI.
    expect(api.askCompanion).not.toHaveBeenCalled();
  });

  it('turns "dừng đi" into stopping a ringing alarm and quietly logs it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 'ring',
          label: 'Ngâm me',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 1000,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('Hết giờ!')).toBeInTheDocument();
    await typeToDragon('dừng đi');
    await waitFor(() => expect(api.updateServerTimer).toHaveBeenCalledWith('ring', 'done'));
    expect(screen.queryByText('Hết giờ!')).not.toBeInTheDocument();
    expect(buddy()).toHaveTextContent('chuông Ngâm me');
    expect(api.askCompanion).not.toHaveBeenCalled();
  });

  it('answers a ringing alarm at once from a long natural sentence, without the AI', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 'ring',
          label: 'Ngâm me',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 1000,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('Hết giờ!')).toBeInTheDocument();
    await typeToDragon('mình kiểm tra rồi, me ngâm xong rồi nha');
    await waitFor(() => expect(api.updateServerTimer).toHaveBeenCalledWith('ring', 'done'));
    expect(screen.queryByText('Hết giờ!')).not.toBeInTheDocument();
    expect(api.askCompanion).not.toHaveBeenCalled();
  });

  it('applies the companion timer actions to the targeted timer', async () => {
    const now = Date.now();
    localStorage.setItem(
      'bep-viet-cook-timers',
      JSON.stringify([
        {
          id: 'egg',
          label: 'Luộc trứng',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 300_000,
        },
        {
          id: 'bone',
          label: 'Hầm xương',
          recipeSlug: 'canh-chua-ca',
          startedAt: now,
          dueAt: now + 600_000,
        },
      ]),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));

    api.askCompanion.mockResolvedValueOnce(
      companion('Ok, thêm cho nồi xương nè.', 'adjust_timer', {
        mode: 'add',
        seconds: 120,
        timer_id: 'bone',
      }),
    );
    await userSays('cho cái nồi xương thêm hai phút nữa được không bạn');
    await waitFor(() => expect(lastSpeech()).toContain('2 phút cho Hầm xương, còn 12 phút'));
    const [request] = api.askCompanion.mock.calls[0] as [CompanionRequest];
    expect(request.timers.map((timer) => timer.id)).toEqual(['egg', 'bone']);
    expect(request.local_seconds).toBeGreaterThanOrEqual(0);
    expect(api.updateServerTimer).toHaveBeenLastCalledWith(
      'bone',
      'snooze',
      expect.closeTo(720, -1),
    );

    api.askCompanion.mockResolvedValueOnce(
      companion('Mình bỏ chuông trứng nhé.', 'cancel_timer', { timer_id: 'egg' }),
    );
    await userSays('thôi khỏi canh trứng nữa đâu nha bạn');
    await waitFor(() => expect(lastSpeech()).toContain('chuông Luộc trứng'));
    expect(api.updateServerTimer).toHaveBeenLastCalledWith('egg', 'cancel');
  });

  it('keeps secondary actions in an accessible bottom sheet', () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    const menu = screen.getByRole('button', { name: 'Nguyên liệu, các bước và cài đặt' });
    menu.focus();
    fireEvent.click(menu);
    const dialog = screen.getByRole('dialog', { name: recipe.name });
    // Mở ở tab "Các bước", focus vào tab đang chọn; chọn một bước là nhảy tới bước đó.
    expect(within(dialog).getByRole('tab', { name: 'Các bước' })).toHaveFocus();
    fireEvent.click(
      within(dialog).getByRole('button', { name: (name) => name.endsWith(recipe.preparation[1]!) }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: recipe.preparation[1] })).toBeInTheDocument();

    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('tab', { name: 'Nguyên liệu' }));
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(3);
    // Esc đóng ngăn kéo và trả focus về nút đã mở.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menu).toHaveFocus();

    // Tắt "Tự đọc từng bước": sang bước mới không đọc to nữa.
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('tab', { name: 'Cài đặt' }));
    fireEvent.click(screen.getByRole('switch', { name: /Tự đọc từng bước/ }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    spoken = [];
    fireEvent.click(screen.getByRole('button', { name: /Xong, bước tiếp/ }));
    expect(screen.getByRole('heading', { name: recipe.preparation[2] })).toBeInTheDocument();
    expect(spoken).toEqual([]);
  });

  it('resumes an interrupted session from the saved step', () => {
    localStorage.setItem(
      'bep-viet-cook-progress',
      JSON.stringify({
        key: 'canh-chua-ca:2',
        stepIndex: 3,
        startedAt: Date.now(),
        dishStartedAt: {},
        logged: [],
      }),
    );
    renderCook('/cook?dish=canh-chua-ca:2');
    // Cùng cách đếm với thẻ món "N bước" (sơ chế + thực hiện).
    const total = recipe.preparation.length + recipe.cooking.length;
    fireEvent.click(screen.getByRole('button', { name: `Nấu tiếp từ bước 3/${total}` }));
    expect(screen.getByText(recipe.preparation[2] ?? recipe.cooking[0]!)).toBeInTheDocument();
  });

  it('shows the alarm hint in the sheet and keeps it hidden after dismissing', () => {
    vi.stubGlobal('Notification', { permission: 'default' });
    try {
      renderCook('/cook?dish=canh-chua-ca:2');
      // Màn mở đầu: tên món chỉ hiện ở tiêu đề lớn.
      expect(screen.getAllByText(recipe.name)).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
      const openSettings = () => {
        fireEvent.click(screen.getByRole('button', { name: 'Nguyên liệu, các bước và cài đặt' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Cài đặt' }));
      };
      openSettings();
      fireEvent.click(screen.getByRole('button', { name: 'Ẩn gợi ý bật chuông' }));
      expect(screen.queryByRole('button', { name: 'Bật chuông' })).not.toBeInTheDocument();
      cleanup();
      renderCook('/cook?dish=canh-chua-ca:2');
      fireEvent.click(screen.getByRole('button', { name: /Bắt đầu nấu|Nấu tiếp/ }));
      openSettings();
      expect(screen.queryByRole('button', { name: 'Ẩn gợi ý bật chuông' })).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does what natural Vietnamese commands ask, several at once, without the AI', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));
    const all = [...recipe.preparation, ...recipe.cooking];

    // Hai việc trong một câu: hẹn giờ rồi sang bước, nói gộp một lần.
    await userSays('Rồng ơi hẹn 10 phút rồi qua bước tiếp nhé');
    await waitFor(() => expect(lastSpeech()).toContain('bước 1 trên'));
    expect(lastSpeech()).toContain('10 phút cho bước này');
    expect(screen.getByRole('heading', { name: all[0] })).toBeInTheDocument();
    expect(api.saveServerTimer).toHaveBeenCalledWith(expect.objectContaining({ seconds: 600 }));

    // Nhảy bước bằng số đọc chữ.
    await userSays('chuyển sang bước ba');
    await waitFor(() => expect(screen.getByRole('heading', { name: all[2] })).toBeInTheDocument());
    await waitFor(() => expect(lastSpeech()).toContain(all[2]!.slice(0, 20)));

    // Hỏi định lượng: trả lời từ danh sách nguyên liệu.
    const item = recipe.ingredients
      .flatMap((group) => group.items)
      .find((entry) => /^[\p{L} ]+$/u.test(entry.name))!;
    await userSays(`cần bao nhiêu ${item.name.toLowerCase()}`);
    await waitFor(() => expect(lastSpeech()).toContain(item.name));

    // Đổi khẩu phần giữ nguyên bước đang nấu.
    await userSays('nấu cho 4 người');
    await waitFor(() => expect(lastSpeech()).toContain('4 người'));
    expect(screen.getByRole('heading', { name: all[2] })).toBeInTheDocument();

    expect(api.askCompanion).not.toHaveBeenCalled();
    expect(assistant.streamAssistantMessage).not.toHaveBeenCalled();
  });

  it('hands off-topic chat to the dragon instead of brushing it off', async () => {
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));

    api.askCompanion.mockResolvedValueOnce({
      ...companion('', 'none'),
      handled: false,
      off_topic: true,
    });
    await userSays('kể chuyện cười đi');
    await waitFor(() => expect(lastSpeech()).toContain('Dùng thêm cà chua'));
    expect(assistant.streamAssistantMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'kể chuyện cười đi',
        mode: 'voice',
        context: expect.objectContaining({ recipe_slug: 'canh-chua-ca' }) as unknown,
      }),
      expect.anything(),
    );
  });

  it('switching to another dish silences the old one and ignores its late replies', async () => {
    let answer: (reply: CompanionReply) => void = () => undefined;
    renderCook('/cook?dish=canh-chua-ca:2');
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(recipe.name));
    fireEvent.click(screen.getByRole('button', { name: /Xong, bước tiếp/ }));
    fireEvent.click(screen.getByRole('button', { name: /Xong, bước tiếp/ }));

    api.askCompanion.mockImplementationOnce(
      () =>
        new Promise<CompanionReply>((resolve) => {
          answer = resolve;
        }),
    );
    await userSays('ok mình chuẩn bị đủ đồ rồi đó');
    await waitFor(() => expect(api.askCompanion).toHaveBeenCalledTimes(1));

    ttsCancel.mockClear();
    fireEvent.click(screen.getByText('test-switch-dish'));
    // Món mới: phiên mới từ đầu, không mang tiến độ/giọng đọc của món cũ.
    expect(await screen.findByRole('heading', { name: otherRecipe.name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bắt đầu nấu' })).toBeInTheDocument();
    expect(ttsCancel).toHaveBeenCalled();

    spoken = [];
    await act(async () => {
      answer(companion('Giỏi quá!', 'next'));
      await Promise.resolve();
    });
    expect(lastSpeech()).not.toContain('Giỏi quá');
    expect(screen.queryByText('Giỏi quá!')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu nấu' }));
    await waitFor(() => expect(lastSpeech()).toContain(otherRecipe.name));
    expect(lastSpeech()).not.toContain(recipe.name);
  });

  it('explains how to start when no dish is selected', () => {
    renderCook('/cook');
    expect(screen.getByRole('heading', { name: 'Chưa chọn món để vào bếp' })).toBeInTheDocument();
  });
});
