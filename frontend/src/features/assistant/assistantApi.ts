import { ApiError, apiDelete, apiPatch, apiPost, apiRequest, apiStream } from '@/lib/api/client';
import { UserFacingError } from '@/lib/errors';

export type AssistantMode = 'ai' | 'local';
export type AttachmentKind = 'image' | 'text' | 'pdf';

export interface AssistantRecipeCard {
  slug: string;
  name: string;
  image_path: string;
  region: string;
  category: string;
  minutes: number;
  difficulty: string;
}

export interface AssistantAttachmentMeta {
  name: string;
  content_type: string;
  size: number;
  kind: AttachmentKind;
  thumbnail?: string | null;
}

export interface AssistantSource {
  title: string;
  url: string;
  /** `web`: nguồn tra cứu bên ngoài (món chưa có trong kho), mở ở thẻ mới. */
  kind: 'recipe' | 'article' | 'guide' | 'doc' | 'web';
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  recipes: AssistantRecipeCard[];
  suggestions: string[];
  actions: { label: string; to: string }[];
  attachments: AssistantAttachmentMeta[];
  /** Nguồn trong kho tri thức (RAG) mà câu trả lời đã dựa vào. */
  sources?: AssistantSource[];
  mode?: AssistantMode | null;
  /** Chỉ có ở phía giao diện: tin nhắn gửi lỗi, cho phép gửi lại. */
  failed?: boolean;
  /** Chỉ có ở phía giao diện: phần trả lời đã nhận trước khi luồng bị đứt (không lưu lại). */
  interrupted?: boolean;
}

export interface AssistantAttachmentUpload {
  name: string;
  content_type: string;
  data: string;
  thumbnail?: string | null;
}

export interface ChatPayload {
  message: string;
  conversation_id?: string | null;
  language: 'vi' | 'en';
  history?: { role: 'user' | 'assistant'; content: string }[];
  attachments?: AssistantAttachmentUpload[];
  recent_recipes?: string[];
  /** `voice`: trò chuyện bằng giọng nói — câu trả lời ngắn, viết để đọc thành lời. */
  mode?: 'voice';
  /** Ngữ cảnh khi hỏi trong chế độ nấu: món đang nấu và bước (0-based: sơ chế rồi nấu). */
  context?: { recipe_slug: string; step_index?: number };
}

export interface ChatResult {
  conversation_id: string | null;
  title: string | null;
  user_message: AssistantMessage;
  reply: AssistantMessage;
}

export interface ConversationSummary {
  id: string;
  title: string;
  preview: string;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: AssistantMessage[];
}

export interface AssistantStatus {
  mode: AssistantMode;
  name: string;
  accepts: string[];
  max_attachments: number;
}

export const assistantKeys = {
  status: ['assistant', 'status'] as const,
  conversations: ['assistant', 'conversations'] as const,
  conversation: (id: string) => ['assistant', 'conversation', id] as const,
};

export function getAssistantStatus(signal?: AbortSignal) {
  return apiRequest<AssistantStatus>('/assistant/status', { signal });
}

export function sendAssistantMessage(payload: ChatPayload, signal?: AbortSignal) {
  return apiRequest<ChatResult>('/assistant/chat', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

/** Bỏ chú thích nguồn [1] (kể cả đang viết dở "[1") khỏi chữ đang stream. */
export function streamingText(text: string) {
  return text.replace(/\s?\[\d+(?:[,\s]+\d+)*\]/g, '').replace(/\s?\[\d*(?:[,\s]+\d*)*$/, '');
}

/**
 * Gửi tin và nhận câu trả lời theo luồng: `onDelta` nhận từng đoạn chữ ngay khi AI viết ra,
 * promise trả về câu trả lời đã lưu (giống `sendAssistantMessage`).
 */
/**
 * Không nhận được byte nào trong chừng này thì coi như luồng đã treo (mất mạng giữa chừng mà
 * trình duyệt không báo). Máy chủ chờ chữ đầu tiên của AI tối đa ~30–40 giây (kể cả chuyển
 * model dự phòng) và gửi sự kiện `start` ngay khi nhận câu hỏi, nên 60 giây là đủ rộng.
 */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;
const STREAM_TIMEOUT_MESSAGE = 'Chú Rồng phản hồi quá lâu. Bấm “Gửi lại” để thử lại nhé.';
const STREAM_INTERRUPTED_MESSAGE =
  'Kết nối bị gián đoạn khi Chú Rồng đang trả lời. Bấm “Gửi lại” để thử lại nhé.';

/**
 * Gửi tin và nhận câu trả lời theo luồng: `onDelta` nhận từng đoạn chữ ngay khi AI viết ra,
 * promise trả về câu trả lời đã lưu (giống `sendAssistantMessage`).
 * Luồng đứt giữa chừng hoặc im lặng quá STREAM_IDLE_TIMEOUT_MS thì ném UserFacingError;
 * `signal` của nơi gọi (đóng khung chat, rời trang) hủy yêu cầu và ném lại AbortError.
 */
export async function streamAssistantMessage(
  payload: ChatPayload,
  { onDelta, signal }: { onDelta: (text: string) => void; signal?: AbortSignal },
): Promise<ChatResult> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener('abort', forwardAbort, { once: true });
  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      controller.abort();
    }, STREAM_IDLE_TIMEOUT_MS);
  };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    touch();
    const response = await apiStream('/assistant/chat/stream', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    reader = response.body?.getReader();
    if (!reader) throw new UserFacingError(STREAM_INTERRUPTED_MESSAGE);
    const decoder = new TextDecoder();
    let buffer = '';
    let result: ChatResult | null = null;
    const handle = (block: string) => {
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data) as Record<string, unknown>;
      } catch {
        // Khối hỏng (proxy cắt ngang): bỏ qua, chờ khối kế tiếp hoặc báo đứt luồng ở cuối.
        return;
      }
      if (event === 'delta' && typeof parsed.text === 'string') onDelta(parsed.text);
      else if (event === 'done') result = parsed as unknown as ChatResult;
      else if (event === 'error') {
        throw new UserFacingError(
          typeof parsed.message === 'string'
            ? parsed.message
            : 'Đã có lỗi xảy ra. Vui lòng thử lại.',
        );
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      touch();
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        handle(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) handle(buffer);
    if (!result) throw new UserFacingError(STREAM_INTERRUPTED_MESSAGE);
    return result;
  } catch (error) {
    if (idleTimedOut) throw new UserFacingError(STREAM_TIMEOUT_MESSAGE);
    if (signal?.aborted || error instanceof UserFacingError || error instanceof ApiError) {
      throw error;
    }
    // reader.read() ném TypeError khi mạng đứt giữa chừng.
    throw new UserFacingError(STREAM_INTERRUPTED_MESSAGE);
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener('abort', forwardAbort);
    // Dừng tải phần còn lại (nếu có) và giải phóng kết nối.
    if (reader) void reader.cancel().catch(() => undefined);
  }
}

export function listConversations(signal?: AbortSignal) {
  return apiRequest<{ data: ConversationSummary[] }>('/assistant/conversations', { signal });
}

export function getConversation(id: string, signal?: AbortSignal) {
  return apiRequest<ConversationDetail>(`/assistant/conversations/${encodeURIComponent(id)}`, {
    signal,
  });
}

export function renameConversation(id: string, title: string) {
  return apiPatch<ConversationSummary>(`/assistant/conversations/${encodeURIComponent(id)}`, {
    title,
  });
}

export function deleteConversation(id: string) {
  return apiRequest<void>(`/assistant/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function clearConversations() {
  return apiRequest<void>('/assistant/conversations', { method: 'DELETE' });
}

export type MemoryKind = 'allergy' | 'diet' | 'household' | 'note';

export interface AssistantMemory {
  id: string;
  content: string;
  kind: MemoryKind;
  created_at: string;
  updated_at: string;
}

export const memoryKeys = { all: ['assistant', 'memories'] as const };

export function listMemories(signal?: AbortSignal) {
  return apiRequest<{ data: AssistantMemory[]; limit: number }>('/assistant/memories', { signal });
}

export function addMemory(content: string) {
  return apiPost<AssistantMemory>('/assistant/memories', { content });
}

export function updateMemory(id: string, content: string) {
  return apiPatch<AssistantMemory>(`/assistant/memories/${encodeURIComponent(id)}`, { content });
}

export function deleteMemory(id: string) {
  return apiDelete(`/assistant/memories/${encodeURIComponent(id)}`);
}

export function clearMemories() {
  return apiDelete('/assistant/memories');
}
