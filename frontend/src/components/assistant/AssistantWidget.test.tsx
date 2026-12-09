import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantWidget } from '@/components/assistant/AssistantWidget';
import type * as AssistantApi from '@/features/assistant/assistantApi';
import { I18nProvider } from '@/features/i18n/I18nContext';
import * as networkToast from '@/features/system/networkToastStore';
import { UserFacingError } from '@/lib/errors';
import { setTtsEngineForTesting, TtsEngine } from '@/features/voice/ttsEngine';

const api = vi.hoisted(() => ({
  getAssistantStatus: vi.fn(),
  sendAssistantMessage: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  clearConversations: vi.fn(),
}));
const authState = vi.hoisted(() => ({ user: null as null | { id: string } }));

// Mặc định buổi tối (giờ Việt Nam) để câu gợi ý nhanh cố định trong test.
vi.mock('@/features/assistant/dayPart', async (importActual) => ({
  ...(await importActual<object>()),
  dayPart: () => 'toi',
}));

vi.mock('@/features/assistant/assistantApi', async () => ({
  ...(await vi.importActual<typeof AssistantApi>('@/features/assistant/assistantApi')),
  ...api,
  // Luồng trả lời dùng chung kịch bản với sendAssistantMessage và phát một đoạn chữ trước.
  streamAssistantMessage: async (
    payload: AssistantApi.ChatPayload,
    handlers: { onDelta: (text: string) => void },
  ) => {
    handlers.onDelta('Đang viết…');
    return (await api.sendAssistantMessage(payload)) as AssistantApi.ChatResult;
  },
}));
vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));

const reply = (content: string, extra: Partial<AssistantApi.AssistantMessage> = {}) => ({
  id: `reply-${content.length}`,
  role: 'assistant' as const,
  content,
  created_at: '2026-10-19T12:00:00Z',
  recipes: [],
  suggestions: [],
  actions: [],
  attachments: [],
  mode: 'local' as const,
  ...extra,
});

function renderWidget() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider>
        <MemoryRouter>
          <AssistantWidget />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  authState.user = null;
  api.getAssistantStatus.mockResolvedValue({
    mode: 'local',
    name: 'Chú Rồng',
    accepts: ['image/png'],
    max_attachments: 3,
  });
  api.sendAssistantMessage.mockImplementation((payload: AssistantApi.ChatPayload) =>
    Promise.resolve({
      conversation_id: authState.user ? 'conv-1' : null,
      title: payload.message,
      user_message: {
        ...reply(payload.message),
        id: `user-${payload.message}`,
        role: 'user',
        mode: null,
      },
      reply: reply('Chú Rồng chọn giúp bạn **Canh chua cá**:', {
        recipes: [
          {
            slug: 'canh-chua-ca',
            name: 'Canh chua cá',
            image_path: '/images/canh-chua-ca.jpg',
            region: 'Nam',
            category: 'Món canh',
            minutes: 35,
            difficulty: 'Dễ',
          },
        ],
        suggestions: ['Đổi món khác'],
      }),
    }),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

describe('AssistantWidget', () => {
  it('opens the chat, sends a question and shows recipe cards with follow-ups', async () => {
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog', { name: 'Trò chuyện với Chú Rồng' });
    expect(within(panel).getByText('Chú Rồng')).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'Tối nay ăn gì?' }));
    expect(await within(panel).findByRole('link', { name: /Canh chua cá/ })).toHaveAttribute(
      'href',
      '/recipes/canh-chua-ca',
    );
    expect(api.sendAssistantMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Tối nay ăn gì?', language: 'vi', conversation_id: null }),
    );

    fireEvent.click(within(panel).getByRole('button', { name: 'Đổi món khác' }));
    await waitFor(() => expect(api.sendAssistantMessage).toHaveBeenCalledTimes(2));
    // Khách gửi kèm lịch sử và các món đã gợi ý để tránh lặp món.
    const [second] = api.sendAssistantMessage.mock.calls[1] as [AssistantApi.ChatPayload];
    expect(second.history?.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(second.recent_recipes).toEqual(['canh-chua-ca']);
  });

  it.each([
    ['phone', true, false],
    ['wide screen', false, true],
  ])(
    'opening a suggested dish on a %s closes the chat only when it covers the page',
    async (_, phone, staysOpen) => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: phone && query.includes('max-width'),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      );
      try {
        renderWidget();
        fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
        const panel = screen.getByRole('dialog', { name: 'Trò chuyện với Chú Rồng' });
        fireEvent.click(within(panel).getByRole('button', { name: 'Tối nay ăn gì?' }));
        fireEvent.click(await within(panel).findByRole('link', { name: /Canh chua cá/ }));
        if (staysOpen) {
          expect(
            screen.getByRole('dialog', { name: 'Trò chuyện với Chú Rồng' }),
          ).toBeInTheDocument();
        } else {
          await waitFor(() =>
            expect(screen.queryByRole('dialog', { name: 'Trò chuyện với Chú Rồng' })).toBeNull(),
          );
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('tapping the dragon scrolls to the latest message and focuses the input', () => {
    const scrollTo = vi.fn();
    const proto = HTMLOListElement.prototype as HTMLOListElement & { scrollTo: unknown };
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    proto.scrollTo = scrollTo;
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 640,
    });
    try {
      renderWidget();
      fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
      // Ngay trong cú chạm: cuộn tức thì xuống cuối và đặt con trỏ vào ô nhập.
      expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'auto' });
      expect(screen.getByRole('textbox', { name: 'Nhập tin nhắn cho Chú Rồng' })).toHaveFocus();
    } finally {
      delete (proto as { scrollTo?: unknown }).scrollTo;
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', original);
    }
  });

  it('opens offline but keeps the message and shows an offline notice when sending', () => {
    const toastSpy = vi.spyOn(networkToast, 'showNetworkToast');
    const onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      renderWidget();
      fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
      const input = screen.getByRole('textbox', { name: 'Nhập tin nhắn cho Chú Rồng' });
      expect(input).toHaveFocus();
      fireEvent.change(input, { target: { value: 'Tối nay ăn gì?' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(toastSpy).toHaveBeenCalledWith('offline', 'assistant');
      expect(api.sendAssistantMessage).not.toHaveBeenCalled();
      expect(input).toHaveValue('Tối nay ăn gì?');
    } finally {
      onLine.mockRestore();
      toastSpy.mockRestore();
    }
  });

  it('shows the reply while it is being written, before the full answer arrives', async () => {
    let finish: (value: unknown) => void = () => undefined;
    api.sendAssistantMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog');
    // Câu gợi ý nhanh theo buổi giờ Việt Nam (test cố định buổi tối).
    fireEvent.click(within(panel).getByRole('button', { name: 'Tối nay ăn gì?' }));
    expect(await within(panel).findByText('Đang viết…')).toBeInTheDocument();
    finish({
      conversation_id: null,
      title: 'Tối nay ăn gì?',
      user_message: { ...reply('Tối nay ăn gì?'), id: 'u1', role: 'user', mode: null },
      reply: reply('Tối nay ăn **Canh chua cá** nhé!', { id: 'r1' }),
    });
    expect(await within(panel).findByText('Canh chua cá')).toBeInTheDocument();
    expect(within(panel).queryByText('Đang viết…')).not.toBeInTheDocument();
  });

  it('keeps guest history in the browser and reopens past chats', async () => {
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog');
    fireEvent.change(within(panel).getByLabelText('Nhập tin nhắn cho Chú Rồng'), {
      target: { value: 'Món canh dễ nấu' },
    });
    fireEvent.keyDown(within(panel).getByLabelText('Nhập tin nhắn cho Chú Rồng'), {
      key: 'Enter',
    });
    await within(panel).findByRole('link', { name: /Canh chua cá/ });

    fireEvent.click(within(panel).getByRole('button', { name: 'Trò chuyện mới' }));
    expect(within(panel).getByText('Mình là Chú Rồng', { exact: false })).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'Lịch sử trò chuyện' }));
    expect(
      within(panel).getByText('Lịch sử đang lưu trên trình duyệt này', { exact: false }),
    ).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: /^Món canh dễ nấu/ }));
    expect(await within(panel).findByRole('link', { name: /Canh chua cá/ })).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'Lịch sử trò chuyện' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Xóa Món canh dễ nấu' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Xóa' }));
    expect(
      await within(panel).findByText('Chưa có cuộc trò chuyện nào', { exact: false }),
    ).toBeInTheDocument();
  });

  it('marks a failed message and resends it', async () => {
    api.sendAssistantMessage.mockRejectedValueOnce(new TypeError('Failed to fetch /internal/path'));
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog');
    fireEvent.click(within(panel).getByRole('button', { name: 'Gợi ý mâm cơm 4 người' }));
    // Lỗi mạng/lập trình không bao giờ hiện nguyên văn cho người dùng.
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('Đã có lỗi xảy ra. Vui lòng thử lại.');
    expect(alert).not.toHaveTextContent('internal');
    fireEvent.click(within(panel).getByRole('button', { name: /Gửi lại/ }));
    expect(await within(panel).findByRole('link', { name: /Canh chua cá/ })).toBeInTheDocument();
  });

  it('keeps the partial reply and the question when the stream is cut off', async () => {
    api.sendAssistantMessage.mockRejectedValueOnce(
      new UserFacingError(
        'Kết nối bị gián đoạn khi Chú Rồng đang trả lời. Bấm “Gửi lại” để thử lại nhé.',
      ),
    );
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog');
    fireEvent.click(within(panel).getByRole('button', { name: 'Gợi ý mâm cơm 4 người' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Kết nối bị gián đoạn');
    // Phần đã viết vẫn còn, có ghi chú bị gián đoạn; không kẹt ở trạng thái "đang viết".
    expect(within(panel).getByText('Đang viết…')).toBeInTheDocument();
    expect(within(panel).getByText('Câu trả lời bị gián đoạn do mất kết nối.')).toBeInTheDocument();
    expect(panel.querySelector('.rc-typing')).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: /Gửi lại/ }));
    expect(await within(panel).findByRole('link', { name: /Canh chua cá/ })).toBeInTheDocument();
    expect(
      within(panel).queryByText('Câu trả lời bị gián đoạn do mất kết nối.'),
    ).not.toBeInTheDocument();
    const [resent] = api.sendAssistantMessage.mock.calls[1] as [AssistantApi.ChatPayload];
    expect(resent.message).toBe('Gợi ý mâm cơm 4 người');
    // Phần trả lời dở dang không bị gửi lại làm lịch sử.
    expect(resent.history?.some((entry) => entry.content === 'Đang viết…')).toBe(false);
  });

  it('saves member chats on the server', async () => {
    authState.user = { id: 'user-1' };
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog');
    fireEvent.click(within(panel).getByRole('button', { name: 'Tối nay ăn gì?' }));
    await within(panel).findByRole('link', { name: /Canh chua cá/ });
    fireEvent.click(within(panel).getByRole('button', { name: 'Đổi món khác' }));
    await waitFor(() =>
      expect(api.sendAssistantMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ conversation_id: 'conv-1', history: undefined }),
      ),
    );
  });
});

describe('AssistantWidget — trò chuyện bằng giọng nói', () => {
  class FakeRecognition {
    static last: FakeRecognition | null = null;
    lang = '';
    continuous = false;
    interimResults = false;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    constructor() {
      FakeRecognition.last = this;
    }
    start() {}
    stop() {}
    abort() {}
    say(text: string) {
      this.onresult?.({
        resultIndex: 0,
        results: [Object.assign([{ transcript: text }], { isFinal: true })],
      });
    }
  }
  const spoken: string[] = [];

  beforeEach(() => {
    spoken.length = 0;
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    class Utterance {
      lang = '';
      voice = null;
      rate = 1;
      pitch = 1;
      volume = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onboundary = null;
      constructor(public text: string) {}
    }
    const synth = Object.assign(new EventTarget(), {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Linh', lang: 'vi-VN', default: true, localService: true }],
      speak: (utterance: Utterance) => {
        if (!utterance.text.trim()) return;
        spoken.push(utterance.text);
        setTimeout(() => utterance.onend?.(), 0);
      },
      cancel: () => undefined,
      resume: () => undefined,
    });
    setTtsEngineForTesting(
      new TtsEngine({
        synth: synth as unknown as SpeechSynthesis,
        Utterance: Utterance as unknown as typeof SpeechSynthesisUtterance,
        createAudio: () => null,
      }),
    );
  });

  afterEach(() => {
    setTtsEngineForTesting(null);
    vi.unstubAllGlobals();
  });

  it('nghe, gửi mode "voice", hiện lời như tin nhắn và đọc câu trả lời', async () => {
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog', { name: 'Trò chuyện với Chú Rồng' });
    const toggle = within(panel).getByRole('button', { name: 'Trò chuyện bằng giọng nói' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(await within(panel).findByText('Chú Rồng đang nghe…')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    FakeRecognition.last!.say('tối nay ăn gì');
    await waitFor(
      () =>
        expect(api.sendAssistantMessage).toHaveBeenCalledWith(
          expect.objectContaining({ message: 'tối nay ăn gì', mode: 'voice' }),
        ),
      { timeout: 4000 },
    );
    // Lời nói hiện như một tin nhắn thường trong khung chat.
    const log = panel.querySelector<HTMLElement>('.rc-log')!;
    expect(await within(log).findByText('tối nay ăn gì')).toBeInTheDocument();
    await waitFor(() => expect(spoken.join(' ')).toContain('Chú Rồng chọn giúp bạn Canh chua cá'), {
      timeout: 4000,
    });
    await within(panel).findByText('Chú Rồng đang nghe…');

    fireEvent.click(within(panel).getByRole('button', { name: 'Kết thúc' }));
    expect(within(panel).queryByText('Chú Rồng đang nghe…')).not.toBeInTheDocument();
  });

  it('gõ chữ vẫn không gửi mode "voice"', async () => {
    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý Chú Rồng' }));
    const panel = screen.getByRole('dialog', { name: 'Trò chuyện với Chú Rồng' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Tối nay ăn gì?' }));
    await waitFor(() => expect(api.sendAssistantMessage).toHaveBeenCalled());
    const [payload] = api.sendAssistantMessage.mock.calls[0] as [AssistantApi.ChatPayload];
    expect(payload.mode).toBeUndefined();
  });
});
