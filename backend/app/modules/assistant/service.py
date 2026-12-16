from __future__ import annotations

import base64
import binascii
import json
import logging
import re
import threading
import time
from collections import defaultdict, deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.core.exceptions import DomainError
from app.core.images import InvalidImageError, decode_image_data_url
from app.modules.account.preferences import read_preferences
from app.modules.assistant import (
    ai,
    cook_context,
    engine,
    household,
    identity,
    knowledge,
    memory,
    persona,
    rag,
    seed,
    smalltalk,
    spoken,
    traits,
    weather,
)
from app.modules.assistant.models import AssistantConversation, AssistantMessage
from app.modules.assistant.phrases import SUGGESTIONS
from app.modules.assistant.schemas import (
    ActionLink,
    AttachmentIn,
    AttachmentMeta,
    ChatRequest,
    ChatResponse,
    ConversationDetail,
    ConversationSummary,
    MessageOut,
    RecipeCard,
    SourceRef,
)
from app.modules.auth.models import User
from app.modules.bepviet_ai import router as bepviet_ai
from app.modules.bepviet_ai import settings as bepviet_settings
from app.modules.bepviet_ai.catalog import SessionRecipeSource
from app.modules.recipes.search import normalize_search

logger = logging.getLogger("bep_viet.assistant")

IMAGE_MAX_BYTES = 5 * 1024 * 1024
PDF_MAX_BYTES = 5 * 1024 * 1024
TEXT_MAX_BYTES = 200 * 1024
TEXT_CONTEXT_CHARS = 6000
RATE_PER_MINUTE = 15
# Cứ mỗi bấy nhiêu lượt trả lời mới kèm chip gợi ý tiếp.
HINT_EVERY = 4
RATE_PER_DAY = 300
# Trần chung cho mọi khách chưa đăng nhập: chặn kẻ đổi IP liên tục để gọi AI miễn phí.
GUEST_BUDGET_PER_DAY = 1000
GUEST_BUDGET_KEY = "guest:all"
MAX_RATE_KEYS = 20_000
ACCEPTS = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
    "text/plain",
    "text/csv",
    "text/markdown",
]
_DATA_URL = re.compile(r"^data:([\w.+-]+/[\w.+-]+)(?:;[\w=-]+)*;base64,([A-Za-z0-9+/=\s]+)$")


class AssistantRateLimitError(DomainError):
    code = "ASSISTANT_RATE_LIMITED"
    status_code = status.HTTP_429_TOO_MANY_REQUESTS


class AssistantAttachmentError(DomainError):
    code = "ASSISTANT_ATTACHMENT_INVALID"


class ConversationNotFoundError(DomainError):
    code = "RESOURCE_NOT_FOUND"
    status_code = status.HTTP_404_NOT_FOUND


# ---------------------------------------------------------------------------
# Giới hạn tần suất trong bộ nhớ tiến trình (đủ cho một máy chủ nhỏ).
# ---------------------------------------------------------------------------
_rate_lock = threading.Lock()
_rate_hits: dict[str, deque[float]] = defaultdict(deque)


def check_rate_limit(key: str, *, now: float | None = None) -> None:
    moment = now if now is not None else time.monotonic()
    with _rate_lock:
        if len(_rate_hits) > MAX_RATE_KEYS:
            # Dọn khóa đã im lặng quá một giờ để bộ đếm không phình bộ nhớ.
            for stale in [k for k, d in _rate_hits.items() if not d or moment - d[-1] > 3600]:
                del _rate_hits[stale]
        if not key.startswith("user:"):
            budget = _rate_hits[GUEST_BUDGET_KEY]
            while budget and moment - budget[0] > 86_400:
                budget.popleft()
            if len(budget) >= GUEST_BUDGET_PER_DAY:
                raise AssistantRateLimitError(
                    "Chú Rồng đang quá bận, bạn đăng nhập để trò chuyện tiếp nhé."
                )
        hits = _rate_hits[key]
        while hits and moment - hits[0] > 86_400:
            hits.popleft()
        last_minute = sum(1 for stamp in hits if moment - stamp <= 60)
        if last_minute >= RATE_PER_MINUTE or len(hits) >= RATE_PER_DAY:
            raise AssistantRateLimitError(
                "Chú Rồng cần nghỉ một chút, bạn chờ ít giây rồi hỏi tiếp nhé."
            )
        hits.append(moment)
        if not key.startswith("user:"):
            _rate_hits[GUEST_BUDGET_KEY].append(moment)


def reset_rate_limits() -> None:
    with _rate_lock:
        _rate_hits.clear()


# ---------------------------------------------------------------------------
# Tệp đính kèm: chỉ đọc trong lượt hiện tại, không lưu nội dung gốc.
# ---------------------------------------------------------------------------
def _process_attachment(item: AttachmentIn) -> tuple[AttachmentMeta, ai.AttachmentPayload]:
    match = _DATA_URL.match(item.data.strip())
    if match is None:
        raise AssistantAttachmentError(f"Không đọc được tệp {item.name}.")
    media_type = match.group(1).lower()
    if media_type.startswith("image/"):
        try:
            image = decode_image_data_url(item.data, max_bytes=IMAGE_MAX_BYTES)
        except InvalidImageError as exc:
            raise AssistantAttachmentError(f"{item.name}: {exc}") from exc
        meta = AttachmentMeta(
            name=item.name,
            content_type=image.content_type,
            size=len(image.data),
            kind="image",
            thumbnail=item.thumbnail,
        )
        payload = ai.AttachmentPayload(
            kind="image",
            media_type=image.content_type,
            base64_data=base64.standard_b64encode(image.data).decode("ascii"),
            name=item.name,
        )
        return meta, payload
    try:
        raw = base64.b64decode(match.group(2), validate=False)
    except (binascii.Error, ValueError) as exc:
        raise AssistantAttachmentError(f"Không đọc được tệp {item.name}.") from exc
    if media_type == "application/pdf":
        if len(raw) > PDF_MAX_BYTES or not raw.startswith(b"%PDF"):
            raise AssistantAttachmentError(f"{item.name}: PDF tối đa 5 MB và phải đúng định dạng.")
        meta = AttachmentMeta(name=item.name, content_type=media_type, size=len(raw), kind="pdf")
        payload = ai.AttachmentPayload(
            kind="pdf",
            media_type=media_type,
            base64_data=base64.standard_b64encode(raw).decode("ascii"),
            name=item.name,
        )
        return meta, payload
    if media_type in ("text/plain", "text/csv", "text/markdown", "text/x-markdown"):
        if len(raw) > TEXT_MAX_BYTES:
            raise AssistantAttachmentError(f"{item.name}: tệp văn bản tối đa 200 KB.")
        text = raw.decode("utf-8", errors="replace").replace("\x00", "")[:TEXT_CONTEXT_CHARS]
        meta = AttachmentMeta(name=item.name, content_type="text/plain", size=len(raw), kind="text")
        return meta, ai.AttachmentPayload(
            kind="text", media_type="text/plain", base64_data="", text=text, name=item.name
        )
    raise AssistantAttachmentError(
        f"{item.name}: Chú Rồng nhận ảnh (JPG, PNG, WebP), PDF hoặc tệp văn bản (.txt, .csv, .md)."
    )


# ---------------------------------------------------------------------------
# Chuyển đổi.
# ---------------------------------------------------------------------------
def _card(entry: engine.RecipeEntry) -> RecipeCard:
    return RecipeCard(
        slug=entry.slug,
        name=entry.name,
        image_path=entry.image_path,
        region=entry.region,
        category=entry.category,
        minutes=entry.minutes,
        difficulty=entry.difficulty,
    )


def _message_out(message: AssistantMessage) -> MessageOut:
    payload = message.payload or {}
    return MessageOut(
        id=str(message.id),
        role="assistant" if message.role == "assistant" else "user",
        content=message.content,
        created_at=message.created_at,
        recipes=[RecipeCard.model_validate(item) for item in payload.get("recipes", [])],
        suggestions=list(payload.get("suggestions", [])),
        actions=[ActionLink.model_validate(item) for item in payload.get("actions", [])],
        attachments=[
            AttachmentMeta.model_validate(item) for item in payload.get("attachments", [])
        ],
        sources=[SourceRef.model_validate(item) for item in payload.get("sources", [])],
        mode=payload.get("mode"),
    )


def _title_from(message: str, attachments: list[AttachmentMeta], language: str) -> str:
    text = " ".join(message.split())
    if not text and attachments:
        text = ("Tệp: " if language == "vi" else "File: ") + attachments[0].name
    if len(text) > 60:
        text = text[:57].rstrip() + "…"
    return text or ("Cuộc trò chuyện mới" if language == "vi" else "New chat")


_BOLD = re.compile(r"\*\*(.+?)\*\*")


def _mentioned(
    reply_text: str,
    candidates: list[engine.RecipeEntry],
    catalog: list[engine.RecipeEntry] | None = None,
) -> list[engine.RecipeEntry]:
    """Món được nhắc trong câu trả lời, theo thứ tự xuất hiện, để gắn thẻ bấm mở món.

    So khớp trọn từ và ưu tiên tên dài nhất: "Canh chua cá lóc Nam Bộ" không kéo theo thẻ
    "Canh chua cá" (món khác). Tên in đậm bị AI rút gọn ("Bê thui Cầu Mống") thì khớp với
    món duy nhất có tên bắt đầu bằng cụm đó."""
    text = f" {normalize_search(reply_text)} "
    pool: list[tuple[int, engine.RecipeEntry]] = []
    seen_slugs: set[str] = set()
    for rank, entries in enumerate((candidates, catalog or [])):
        for entry in entries:
            if entry.name_norm and entry.slug not in seen_slugs:
                seen_slugs.add(entry.slug)
                pool.append((rank, entry))

    spans: list[tuple[int, int, int, engine.RecipeEntry]] = []
    for rank, entry in pool:
        needle = f" {entry.name_norm} "
        start = text.find(needle)
        while start >= 0:
            spans.append((start, start + len(needle) - 1, rank, entry))
            start = text.find(needle, start + 1)
    # Tên dài nhất thắng; cùng độ dài thì ưu tiên món ứng viên đã đưa cho AI.
    spans.sort(key=lambda span: (-(span[1] - span[0]), span[2], span[0]))
    taken: list[tuple[int, int, engine.RecipeEntry]] = []

    def free(start: int, end: int) -> bool:
        return all(end <= taken_start or start >= taken_end for taken_start, taken_end, _ in taken)

    for start, end, _, entry in spans:
        if free(start, end):
            taken.append((start, end, entry))

    for match in _BOLD.finditer(reply_text):
        phrase = normalize_search(match.group(1))
        if len(phrase.split()) < 2:
            continue
        start = text.find(f" {phrase} ")
        if start < 0:
            continue
        end = start + len(phrase) + 1
        if not free(start, end):
            continue
        prefixed = [
            (rank, entry) for rank, entry in pool if entry.name_norm.startswith(phrase + " ")
        ]
        if not prefixed:
            continue
        best_rank = min(rank for rank, _ in prefixed)
        best = [entry for rank, entry in prefixed if rank == best_rank]
        if len(best) == 1:
            taken.append((start, end, best[0]))

    taken.sort(key=lambda item: item[0])
    ordered: list[engine.RecipeEntry] = []
    for _, _, entry in taken:
        if entry not in ordered:
            ordered.append(entry)
    return ordered[:4]


def _sources(hits: list[rag.Hit]) -> list[dict[str, str]]:
    refs: list[dict[str, str]] = []
    for hit in hits:
        if all(
            (ref["url"], ref["title"]) != (hit.chunk.url, hit.chunk.title.split(" — ")[0])
            for ref in refs
        ):
            title = hit.chunk.title.split(" — ")[0]
            refs.append({"title": title, "url": hit.chunk.url, "kind": hit.chunk.source_type})
    return refs[:4]


# ---------------------------------------------------------------------------
# Hội thoại.
# ---------------------------------------------------------------------------
def _get_conversation(session: Session, user: User, conversation_id: UUID) -> AssistantConversation:
    conversation = session.get(AssistantConversation, conversation_id)
    if conversation is None or conversation.user_id != user.id:
        raise ConversationNotFoundError("Không tìm thấy cuộc trò chuyện.")
    return conversation


def tone_for(user: User | None) -> persona.Persona:
    """Giọng trả lời theo cài đặt tài khoản; khách luôn dùng giọng thân thiện."""
    if user is None:
        return "friendly"
    return "sassy" if read_preferences(user.preferences).assistant_sassy else "friendly"


_tone = tone_for


def _wants_block(intent: engine.Intent, language: str) -> str:
    """Báo cho AI yêu cầu vị/cách nấu đã nhận ra; <kho_mon> đã xếp theo mức phù hợp."""
    if not intent.traits:
        return ""
    wants = ", ".join(traits.labels(intent.traits, "vi"))
    return (
        f"<yeu_cau_mon>Người dùng muốn món: {wants}. Các món trong <kho_mon> đã xếp từ phù hợp "
        "nhất; chọn món khớp nhất, nếu chỉ gần giống thì nói rõ điểm khác.</yeu_cau_mon>\n"
    )


OFF_CATALOG_BLOCK = (
    "<mon_ngoai_kho>Món người dùng hỏi/đề xuất chưa có trong kho Bếp Việt. Nói ấm áp một câu "
    'rằng kho chưa có món này, rồi đưa công thức gọn: ghi tên món in đậm kèm nhãn "(món ngoài '
    'kho Bếp Việt)" (tiếng Anh: "(not in the Bếp Việt catalog)"), một dòng nguyên liệu chính, '
    '3–5 bước ngắn "- Bước 1: …". Nếu tra được Google Search: dựa vào nguồn uy tín, viết lại '
    "bằng lời của mình, không chép nguyên văn, cuối câu ghi ngắn tên nguồn; không tra được thì nói "
    "rõ đây là cách làm tham khảo. Không bịa đường link. Nếu <kho_mon> có món thật sự gần giống "
    "thì gợi ý thêm 1–2 món đó (ghi đúng tên). Vẫn tránh thứ người dùng dị ứng/kiêng."
    "</mon_ngoai_kho>\n"
)


def _pantry_block(
    intent: engine.Intent, catalog: list[engine.RecipeEntry], allowed: list[engine.RecipeEntry]
) -> tuple[str, bool, list[engine.RecipeEntry]]:
    """Chỉ dẫn cho AI khi người dùng kể nguyên liệu đang có: món trong kho xếp theo độ phủ,
    món thiếu gì, và có cần đề xuất món ngoài kho không (kho ít món hợp)."""
    matches = engine.pantry_matches(intent, allowed or catalog)
    picks = engine.pick_pantry(matches, limit=5)
    weak = engine.pantry_weak(matches, intent.pantry)
    have = ", ".join(item.label for item in intent.pantry)
    lines = [
        f"- {match.entry.name}: dùng {', '.join(match.used)}; "
        + (
            f"cần thêm {', '.join(match.missing[:4])}"
            if match.missing
            else "không cần mua thêm (ngoài gia vị cơ bản)"
        )
        for match in picks
    ]
    text = (
        f"<nguyen_lieu_san_co>Người dùng đang có: {have}. Món trong kho Bếp Việt hợp nhất (đã lọc "
        "kiêng/dị ứng, xếp theo độ phủ nguyên liệu; mắm, muối, đường, dầu, hành, tỏi coi như nhà "
        "nào cũng có):\n"
        + ("\n".join(lines) or "(kho chưa có món nào dùng các nguyên liệu này)")
        + '\nTrả lời: chọn tối đa 3 món trong danh sách trên, mỗi món một dòng "- **Tên món** — '
        'dùng …; cần thêm …" (ghi đúng tên món, nói rõ cần mua thêm gì).'
    )
    if weak:
        text += (
            " Kho có ít món hợp: đề xuất thêm 1–2 món NGOÀI KHO dùng tốt các nguyên liệu này, "
            'đặt SAU các món trong kho; mỗi món ghi tên in đậm kèm nhãn "(món ngoài kho Bếp '
            'Việt)" (tiếng Anh: "(not in the Bếp Việt catalog)"), một dòng nguyên liệu chính và '
            "3–5 bước ngắn; dựa vào nguồn tra cứu nếu có, ghi ngắn tên nguồn, không bịa đường link."
        )
    avoid = ", ".join(engine.ingredient_label(word) for word in intent.exclude)
    if avoid:
        text += f" Món nào cũng tuyệt đối không dùng: {avoid}."
    return text + "</nguyen_lieu_san_co>\n", weak, [match.entry for match in picks]


def _intent_block(intent: engine.Intent) -> str:
    """Báo cho AI loại câu hỏi mà bộ máy nội bộ đã nhận ra, để trả lời đúng trọng tâm."""
    if intent.tip is not None:
        kind = (
            "Người dùng hỏi kỹ thuật/xử lý sự cố khi nấu"
            if intent.kind == "tip"
            else "Người dùng hỏi cách nấu món này kèm một vấn đề cụ thể"
        )
        return (
            f"<meo_bep>{kind}: trả lời thẳng nguyên nhân và cách làm (gạch đầu dòng ngắn), "
            "không gợi ý món mới. Mẹo đã kiểm chứng của Bếp Việt:\n"
            f"{intent.tip.title}\n{intent.tip.text()}</meo_bep>\n"
        )
    if intent.diet:
        label = engine.DIET_LABEL.get(intent.diet, "")
        return (
            f"<che_do_an>Gợi ý cho {label}. <kho_mon> đã loại món không hợp (đồ ngọt, chè, món "
            "nhiều tinh bột/chiên/mặn tùy trường hợp); chỉ chọn trong đó, ưu tiên rau, canh, "
            "đạm nạc. Kết bằng một câu ngắn: đây là gợi ý ăn uống chung, không thay cho tư vấn "
            "của bác sĩ. Không đưa số liệu hay công dụng chữa bệnh.</che_do_an>\n"
        )
    if intent.kind == "plan":
        budget = f", ngân sách khoảng {intent.budget // 1000}k" if intent.budget else ""
        return (
            f"<thuc_don_nhieu_ngay>Người dùng muốn thực đơn {intent.plan_days} ngày{budget}. Lập "
            "gọn mỗi ngày một món mặn, một canh, một rau từ <kho_mon> (món quen, rẻ nếu cần tiết "
            "kiệm), không trùng món; nhắc có thể lưu ở Kế hoạch nấu ăn (/planner) để có danh sách "
            'đi chợ. Không hiểu "1 tuần" hay số tiền là bữa ăn.</thuc_don_nhieu_ngay>\n'
        )
    return ""


def _turn_block(dishes: bool, restricted: list[str]) -> str:
    """Chỉ dẫn riêng lượt này: có nên gợi ý món không, có cần nhắc kiêng/dị ứng không."""
    parts: list[str] = []
    if not dishes:
        parts.append(
            "Người dùng KHÔNG nhờ gợi ý món ở lượt này: trả lời đúng câu hỏi, không tự gợi ý, "
            "liệt kê hay mời xem món."
        )
    if restricted:
        labels = ", ".join(engine.ingredient_label(word) for word in restricted)
        parts.append(
            f"Lượt này nhắc tới {labels} — thứ người dùng không ăn được (dị ứng/kiêng): nhắc ngắn "
            "một câu và đề xuất món thay thế trong <kho_mon>."
        )
    else:
        parts.append(
            "Lượt này không liên quan tới thứ người dùng kiêng/dị ứng: lọc âm thầm, KHÔNG nhắc "
            "tới các ràng buộc đó trong câu trả lời."
        )
    return "<luot_nay>" + " ".join(parts) + "</luot_nay>\n"


def _quip(kind: str, intent: engine.Intent, payload: ChatRequest) -> str:
    language = payload.language
    return persona.contextual_quip(
        kind,
        language,
        message=payload.message,
        recipe=intent.recipe.name if intent.kind == "recipe" and intent.recipe else None,
        wants=traits.labels(intent.traits, language),
        avoid=[engine.ingredient_label(word, language) for word in intent.said_exclude],
        minutes=intent.max_minutes,
        have=[engine.ingredient_label(word, language) for word in intent.include],
        meal=engine.MEAL_LABEL[intent.meal][language] if intent.meal else None,
    )


@dataclass(slots=True)
class _Draft:
    """Câu trả lời dự phòng của bộ máy nội bộ cùng tham số gọi AI (nếu AI đang bật)."""

    fallback: dict[str, Any]
    ai_args: dict[str, Any] | None = None
    hits: list[rag.Hit] = field(default_factory=list)
    candidates: list[engine.RecipeEntry] = field(default_factory=list)
    # Món hợp lệ (đã lọc dị ứng/kiêng) để gắn thẻ cho món AI nhắc ngoài danh sách ứng viên.
    catalog: list[engine.RecipeEntry] = field(default_factory=list)
    # Người dùng có nhờ gợi ý/tìm món không; không thì câu trả lời không kèm thẻ món.
    dishes: bool = True


def _wants_dishes(message: str, intent: engine.Intent, *, has_files: bool) -> bool:
    """Chỉ gợi ý món khi được nhờ (ăn gì, gợi ý, tìm món) hoặc đang hỏi về một món cụ thể.
    Hỏi kỹ thuật nấu, trò chuyện, thời tiết… thì trả lời đúng câu đó, không chèn món."""
    if intent.kind in ("off_topic", "tip"):
        # Ngoài phạm vi, hỏi mẹo/xử lý sự cố: trả lời đúng câu đó, không chèn thẻ món.
        return has_files
    if has_files or intent.full_meal or intent.pantry:
        return True
    if intent.kind in ("recipe", "pick", "plan", "unknown_dish"):
        return True
    if engine.asks_for_dishes(message):
        return True
    return intent.kind == "suggest" and not rag.is_question(message)


def _restriction_note(
    words: list[str],
    language: str,
    intent: engine.Intent,
    catalog: list[engine.RecipeEntry],
    prefs: engine.Preferences | None,
) -> tuple[str, engine.RecipeEntry | None]:
    """Nhắc kiêng/dị ứng chỉ khi lượt này nhắc tới đúng thứ đó; kèm món thay nếu món hỏi vi phạm."""
    if not words:
        return "", None
    en = language == "en"
    labels = ", ".join(engine.ingredient_label(word, "en" if en else "vi") for word in words[:3])
    recipe = intent.recipe if intent.kind == "recipe" else None
    if recipe is not None and not engine.allowed(recipe, prefs):
        allowed = [e for e in catalog if e.slug != recipe.slug and engine.allowed(e, prefs)]
        # Ưu tiên món cùng loại (canh thay canh), không có thì món hợp lệ bất kỳ.
        alt = next((e for e in allowed if e.category == recipe.category), None) or next(
            iter(allowed), None
        )
        if en:
            tip = f" Try **{alt.name}** instead." if alt else ""
            return f"Heads-up: this dish has {labels}, which you said you can't eat.{tip}", alt
        tip = f" Bạn thử **{alt.name}** thay nhé." if alt else ""
        return f"Lưu ý: món này có {labels} — thứ bạn đã dặn là không ăn được.{tip}", alt
    if en:
        return f"Since you don't eat {labels}, I've left those dishes out.", None
    return f"Bạn không ăn {labels} nên mình đã bỏ các món có {labels}.", None


def _draft_reply(
    session: Session,
    *,
    payload: ChatRequest,
    user: User | None,
    history: list[tuple[str, str]],
    avoid: set[str],
    files: list[ai.AttachmentPayload],
    attachment_text: str,
    tone: persona.Persona,
) -> _Draft:
    notes = memory.notes(session, user)
    # Cài đặt tài khoản (dị ứng, số người, ăn cay, ăn chay…) gộp với ghi nhớ; khách chỉ có ghi nhớ.
    prefs, family = household.for_turn(user, notes, payload.message)
    catalog = engine.load_catalog(session)
    # Gợi ý tiếp (chip, lời mời đổi món) chỉ thỉnh thoảng: lượt đầu, khi chưa hiểu câu hỏi,
    # hoặc mỗi vài lượt, để cuộc trò chuyện không lặp đi lặp lại.
    turns = sum(role == "assistant" for role, _ in history)
    periodic = turns == 0 or turns % HINT_EVERY == HINT_EVERY - 1
    local = engine.reply(
        payload.message,
        catalog,
        language=payload.language,
        avoid=avoid,
        attachment_text=attachment_text,
        has_images=any(file.kind in ("image", "pdf") for file in files),
        preferences=prefs,
        hints=periodic,
        previous=_last_reply(history),
    )
    show_hints = periodic or local.intent.kind == "fallback"
    dishes = _wants_dishes(payload.message, local.intent, has_files=bool(files))
    content = local.content
    recipes = local.recipes
    sources: list[dict[str, str]] = []
    kind = local.intent.kind
    query = rag.build_query(f"{payload.message}\n{attachment_text}".strip(), history)
    use_ai = ai.ai_enabled()
    # Hỏi thời tiết: lấy số liệu thật (Open-Meteo) rồi gợi ý món hợp trời; AI chỉ diễn đạt lại.
    forecast = (
        weather.reply(
            payload.message,
            catalog,
            language=payload.language,
            preferences=prefs,
            avoid=avoid,
            suggest=engine.asks_for_dishes(payload.message),
        )
        if not files and weather.detect(payload.message)
        else None
    )
    if forecast is not None:
        content = forecast.content
        recipes = forecast.recipes
        kind = "weather"
        dishes = engine.asks_for_dishes(payload.message)
    talk = smalltalk.detect(payload.message) if not files and forecast is None else None
    if talk is not None:
        chatter = smalltalk.reply(talk, payload.language, sassy=tone == "sassy")
        chat_only = talk.strong or kind in ("fallback", "off_topic", "greeting", "thanks", "help")
        if chat_only and use_ai:
            # Có AI thì để AI đáp; câu soạn sẵn này chỉ dùng khi AI im lặng, không kèm món.
            content, recipes, dishes = chatter, [], False
        elif chat_only:
            # Chuyện ngoài lề: đáp như người với người, không chèn gợi ý món hay chip.
            return _Draft(
                fallback={
                    "content": chatter,
                    "recipes": [],
                    "suggestions": [],
                    "actions": [],
                    "sources": [],
                    "mode": "local",
                },
                dishes=False,
            )
        else:
            # Chủ đề nhẹ ("buồn quá, ăn gì cho vui?"): một câu đồng cảm rồi mới gợi ý.
            content = f"{chatter}\n\n{content}"
            tone = "friendly"
    asked = [local.intent.recipe] if local.intent.kind == "recipe" and local.intent.recipe else []
    restricted = engine.restrictions_mentioned(payload.message, prefs, asked)
    hits: list[rag.Hit] = []
    # Không có AI: dùng kho tri thức khi bộ máy nội bộ chưa hiểu, hoặc khi người dùng hỏi
    # chi tiết về một món/tài liệu cụ thể ("phở bò hầm bao lâu?") mà bộ máy chỉ gợi ý chung.
    fallback = local.intent.kind == "fallback"
    specific = (
        local.intent.kind in ("suggest", "pick")
        and local.intent.diet is None
        and not local.intent.pantry
        and rag.is_question(payload.message)
    ) or (
        # Hỏi số liệu ("hầm xương bao lâu") của một món có trong kho: số liệu lấy từ chính công
        # thức nếu tìm được; không thì mới dùng mẹo bếp chung.
        local.intent.kind == "tip" and engine.asks_quantity(payload.message)
    )
    # Hỏi cách dùng tính năng ("làm sao xóa tài khoản?"): ưu tiên tài liệu hướng dẫn/quản trị
    # viên dạy nếu khớp chắc, thay vì câu trả lời soạn sẵn chung chung của chủ đề.
    guide_question = (
        kind == "topic"
        and local.intent.topic not in ("about", "contact")
        and rag.is_question(payload.message)
    )
    if use_ai or ((fallback or specific or guide_question) and not files and forecast is None):
        hits = rag.retrieve(session, query, k=get_settings().rag_top_k)
    ai_args: dict[str, Any] | None = None
    candidates: list[engine.RecipeEntry] = []
    # Hỏi cách nấu một món kho Bếp Việt chưa có: cho AI tra nguồn web (Google Search).
    off_catalog = (
        not files
        and forecast is None
        and local.intent.recipe is None
        and (not local.intent.candidates or local.intent.kind == "unknown_dish")
        and (engine.asks_how_to(payload.message) or local.intent.kind == "unknown_dish")
        and not any(
            hit.chunk.source_type == "recipe" and rag.confident(query, hit.chunk) for hit in hits
        )
    )
    allowed_catalog: list[engine.RecipeEntry] = []
    if use_ai:
        by_slug = {entry.slug: entry for entry in catalog}
        if forecast is not None:
            candidates.extend(forecast.recipes)
        for hit in hits:
            entry = by_slug.get(hit.chunk.source_key) if hit.chunk.source_type == "recipe" else None
            if entry is not None and entry not in candidates:
                candidates.append(entry)
        for entry in [
            *engine.candidate_recipes(query, catalog, avoid=avoid, preferences=prefs),
            *local.recipes,
        ]:
            if entry not in candidates:
                candidates.append(entry)
        # Món vi phạm dị ứng/kiêng trong ghi nhớ không bao giờ được đưa cho AI gợi ý.
        diet = local.intent.diet
        allowed_catalog = [
            entry
            for entry in catalog
            if engine.allowed(entry, prefs) and (diet is None or engine.diet_ok(entry, diet))
        ]
        candidates = [
            entry
            for entry in candidates
            if engine.allowed(entry, prefs) and (diet is None or engine.diet_ok(entry, diet))
        ][:14]
        pantry_block, pantry_weak = "", False
        if local.intent.pantry and not files:
            pantry_block, pantry_weak, ranked = _pantry_block(
                local.intent, catalog, allowed_catalog
            )
            # Món xếp theo nguyên liệu đứng đầu danh sách đưa cho AI.
            candidates = [*ranked, *(e for e in candidates if e not in ranked)][:14]
        ai_args = {
            # Câu nhắc ngôn ngữ chỉ gửi cho AI, không lưu vào lịch sử trò chuyện.
            "message": payload.message + identity.language_note(payload.message, payload.language)
            if payload.message.strip()
            else payload.message,
            "history": history,
            "candidates": candidates,
            "attachments": files,
            "language": payload.language,
            "knowledge": (forecast.context if forecast is not None else "")
            + _wants_block(local.intent, payload.language)
            + _intent_block(local.intent)
            + _turn_block(dishes, restricted)
            + (OFF_CATALOG_BLOCK if off_catalog else "")
            + pantry_block
            + rag.context_block(hits),
            "memories": "\n".join(
                block
                for block in (household.context_block(family), memory.context_block(notes))
                if block
            ),
            # Bản sắc đã nằm trong prompt hệ thống; ở đây chỉ thêm giọng điệu.
            "persona": persona.tone_block(tone),
            "moment": engine.moment_block(),
            "grounded": off_catalog or pantry_weak,
            # AI ghi nguồn web tìm được vào đây (chỉ khi có tra cứu).
            "web_sources": [],
        }
    elif hits:
        # Không có AI: trích câu trả lời từ tài liệu khớp nhất thay vì câu "chưa hiểu".
        pool = (
            [hit for hit in hits if hit.chunk.source_type in ("doc", "guide")]
            if guide_question
            else hits
        )
        answer = rag.extractive_answer(
            query, pool, payload.language, must_name_source=not (fallback or guide_question)
        )
        if answer:
            content, used = answer
            sources = _sources([used])
            top = used.chunk
            entry = next((item for item in catalog if item.slug == top.source_key), None)
            allowed = top.source_type == "recipe" and entry and engine.allowed(entry, prefs)
            recipes = [entry] if allowed and entry else []
            kind = "knowledge"
    # Kiêng/dị ứng được lọc âm thầm; chỉ nhắc khi lượt này nói tới đúng thứ đó.
    note, alt = _restriction_note(restricted, payload.language, local.intent, catalog, prefs)
    if note:
        content = f"{content}\n\n{note}"
        if alt is not None and alt not in recipes:
            recipes = [*recipes, alt]
    if tone == "sassy" and local.intent.diet is None:
        # Chỉ dùng khi trả lời bằng bộ máy nội bộ (AI đã tự nói giọng trả treo). Câu hỏi sức
        # khỏe thì giữ giọng nghiêm túc.
        quip_kind = {"off_topic": "fallback", "tip": "knowledge"}.get(kind, kind)
        content = persona.decorate(content, _quip(quip_kind, local.intent, payload))
    return _Draft(
        fallback={
            "content": content,
            "recipes": [_card(entry).model_dump() for entry in recipes],
            "suggestions": local.suggestions[:4] if show_hints else [],
            "actions": local.actions,
            "sources": sources,
            "mode": "local",
        },
        ai_args=ai_args,
        hits=hits,
        candidates=candidates,
        catalog=allowed_catalog,
        dishes=dishes,
    )


_BRACKET = re.compile(r"\s?\[([^\[\]\n]{2,80})\](?!\()")


def _drop_name_brackets(content: str, draft: _Draft) -> str:
    """Mô hình đôi khi "trích nguồn" bằng tên món trong ngoặc vuông thay vì số đoạn: bỏ đi."""
    names = {entry.name_norm for entry in draft.candidates}
    names.update(normalize_search(hit.chunk.title.split(" — ")[0]) for hit in draft.hits)

    def replace(match: re.Match[str]) -> str:
        return "" if normalize_search(match.group(1)) in names else match.group(0)

    return _BRACKET.sub(replace, content)


# "**Phở cuốn chiên** (món ngoài kho Bếp Việt)": món AI đề xuất ngoài kho, không gắn thẻ món.
_OFF_CATALOG_NAME = re.compile(
    r"\*\*([^*\n]{2,80})\*\*\s*[(\[]\s*(?:món\s+)?(?:ngoài kho|not in (?:the )?(?:Bếp Việt )?"
    r"catalog|outside (?:the |our )?catalog)",
    re.IGNORECASE,
)


def _without_off_catalog(content: str) -> str:
    """Bỏ tên các món ngoài kho khỏi đoạn dùng để dò thẻ món (chỉ món trong kho mới có thẻ)."""
    for name in {match.group(1).strip() for match in _OFF_CATALOG_NAME.finditer(content)}:
        content = re.sub(re.escape(name), " ", content, flags=re.IGNORECASE)
    return content


def _final_reply(draft: _Draft, ai_text: str | None) -> dict[str, Any]:
    """Ghép câu trả lời AI (nếu có) với chip/thao tác của bộ máy nội bộ."""
    if not ai_text:
        return dict(draft.fallback)
    language = str((draft.ai_args or {}).get("language", "vi"))
    # Hậu kiểm bản sắc: không để câu tự nhận là mô hình/hãng khác hay thẻ nội bộ lọt ra ngoài.
    content, cited = rag.extract_citations(identity.scrub(ai_text, language), draft.hits)
    content = _drop_name_brackets(content, draft)
    return {
        **draft.fallback,
        "content": content,
        "recipes": [
            _card(entry).model_dump()
            for entry in _mentioned(_without_off_catalog(content), draft.candidates, draft.catalog)
        ]
        if draft.dishes
        else [],
        "sources": [*_sources(cited), *(draft.ai_args or {}).get("web_sources", [])[:3]],
        "mode": "ai",
    }


@dataclass(slots=True)
class Turn:
    """Một lượt chat đã chuẩn bị xong (đọc CSDL, chọn món, tìm tài liệu), chỉ còn chờ AI viết."""

    payload: ChatRequest
    user_id: UUID | None
    conversation_id: UUID | None
    new_title: str | None
    metas: list[AttachmentMeta]
    reply: dict[str, Any] | None = None
    draft: _Draft | None = None


def begin_turn(session: Session, *, payload: ChatRequest, user: User | None) -> Turn:
    processed = [_process_attachment(item) for item in payload.attachments]
    metas = [meta for meta, _ in processed]
    files = [file for _, file in processed]
    attachment_text = "\n".join(file.text for file in files if file.kind == "text")
    # Kiểm tra kho tri thức trước mọi thao tác ghi; việc đồng bộ thật sự chạy ở nền.
    knowledge.ensure_fresh(session.get_bind())

    conversation_id: UUID | None = None
    new_title: str | None = None
    history: list[tuple[str, str]]
    avoid = set(payload.recent_recipes)
    if user is not None:
        if payload.conversation_id:
            conversation = _get_conversation(session, user, payload.conversation_id)
            conversation_id = conversation.id
            previous = list(
                session.scalars(
                    select(AssistantMessage)
                    .where(AssistantMessage.conversation_id == conversation.id)
                    .order_by(AssistantMessage.created_at.desc())
                    .limit(12)
                )
            )[::-1]
        else:
            new_title = _title_from(payload.message, metas, payload.language)
            previous = []
        history = [(item.role, item.content) for item in previous]
        for item in previous:
            avoid.update(card.get("slug", "") for card in (item.payload or {}).get("recipes", []))
    else:
        history = [(item.role, item.content) for item in payload.history]

    turn = Turn(
        payload=payload,
        user_id=user.id if user else None,
        conversation_id=conversation_id,
        new_title=new_title,
        metas=metas,
    )
    tone = _tone(user)
    command = memory.parse_command(payload.message) if not files else None
    if (
        user is not None
        and not files
        and (
            (command is not None and command.action == "recall")
            or (command is None and household.asks_profile(payload.message))
        )
    ):
        # "Bạn biết gì về tôi / nhà tôi mấy người": trả lời từ Cài đặt + ghi nhớ của chính
        # người đang đăng nhập, không gửi tới AI.
        content, actions, suggestions = household.describe(
            user, memory.notes(session, user), payload.language
        )
        turn.reply = {
            "content": content,
            "recipes": [],
            "suggestions": suggestions,
            "actions": actions,
            "sources": [],
            "mode": "local",
        }
        return turn
    if command is not None:
        # Lệnh ghi nhớ trả lời xác định, không cần AI và không gửi đi đâu.
        content, actions, suggestions = memory.handle(session, user, command, payload.language)
        if tone == "sassy" and user is not None:
            content = persona.decorate(content, persona.quip("memory", payload.language))
        turn.reply = {
            "content": content,
            "recipes": [],
            "suggestions": suggestions,
            "actions": actions,
            "sources": [],
            "mode": "local",
        }
        return turn
    probe = identity.detect(payload.message, payload.language) if not files else None
    if probe is not None:
        # Hỏi danh tính/mô hình/hướng dẫn hệ thống: câu trả lời thương hiệu cố định, tức thì,
        # không gửi tới AI nên không thể bị dụ tiết lộ.
        content, actions = identity.answer(probe, sassy=tone == "sassy")
        turn.reply = {
            "content": content,
            "recipes": [],
            "suggestions": SUGGESTIONS[probe.language][:3],
            "actions": actions,
            "sources": [],
            "mode": "local",
        }
        return turn
    if user is not None and not files:
        # Người dùng kể về mình ("nhà tôi có trẻ nhỏ", "tôi không ăn bề bề"): ghi nhớ âm thầm để
        # áp dụng từ lượt này và các phiên sau. Khách chỉ dùng lịch sử của phiên hiện tại.
        memory.capture(session, user, payload.message)
    # Đang nấu một món (vào bếp): trả lời bám đúng công thức và bước đang làm.
    cooking = (
        cook_context.load(
            session, payload.context.recipe_slug, payload.context.step_index, payload.language
        )
        if payload.context is not None and not files
        else None
    )
    cook_answer = (
        cook_context.answer(cooking, payload.message, payload.language, _last_reply(history))
        if cooking is not None
        else None
    )
    if cook_answer is not None and not ai.ai_enabled():
        turn.reply = _plain_reply(cook_answer)
        return turn
    inhouse = (
        None
        if files or cooking is not None or weather.detect(payload.message)
        else _inhouse_reply(session, payload=payload, user=user, history=history, avoid=avoid)
    )
    if inhouse is not None:
        turn.reply = inhouse
        return turn
    draft = _draft_reply(
        session,
        payload=payload,
        user=user,
        history=history,
        avoid=avoid,
        files=files,
        attachment_text=attachment_text,
        tone=tone,
    )
    if cooking is not None:
        if cook_answer is not None:
            # AI im lặng/lỗi thì vẫn có câu trả lời đúng công thức thay vì gợi ý món chung chung.
            draft.fallback = _plain_reply(cook_answer)
        if draft.ai_args is not None:
            draft.ai_args["knowledge"] = (
                cook_context.prompt_block(cooking) + draft.ai_args["knowledge"]
            )
    if payload.mode == "voice" and draft.ai_args is not None:
        draft.ai_args["persona"] = "\n".join(
            block
            for block in (draft.ai_args["persona"], spoken.VOICE_BLOCK[payload.language])
            if block
        )
    if draft.ai_args is None:
        turn.reply = draft.fallback
    else:
        turn.draft = draft
    return turn


def _last_reply(history: list[tuple[str, str]]) -> str:
    return next((content for role, content in reversed(history) if role == "assistant"), "")


def _plain_reply(content: str) -> dict[str, Any]:
    return {
        "content": content,
        "recipes": [],
        "suggestions": [],
        "actions": [],
        "sources": [],
        "mode": "local",
    }


def _for_listening(turn: Turn, reply: dict[str, Any]) -> dict[str, Any]:
    """Chế độ giọng nói: nội dung thành vài câu nói ngắn (bỏ markdown, đọc số/đơn vị)."""
    if turn.payload.mode != "voice":
        return reply
    content = spoken.to_speech(
        str(reply.get("content") or ""), turn.payload.language, message=turn.payload.message
    )
    return {**reply, "content": content or str(reply.get("content") or "")}


def _inhouse_reply(
    session: Session,
    *,
    payload: ChatRequest,
    user: User | None,
    history: list[tuple[str, str]],
    avoid: set[str],
) -> dict[str, Any] | None:
    """AI riêng của Bếp Việt: trả lời ngay các ý định đã qua cổng chấm điểm (chế độ auto).

    Chế độ shadow (mặc định) chỉ ghi log dự đoán để đo trên lưu lượng thật, luôn trả None.
    """
    if bepviet_settings.current().mode == "off":
        return None
    notes = memory.notes(session, user)
    decision = bepviet_ai.decide(
        payload.message,
        language=payload.language,
        context=bepviet_ai.Context(
            source=SessionRecipeSource(session),
            history=history,
            avoid=avoid,
            preferences=household.for_turn(user, notes, payload.message)[0],
        ),
    )
    if decision.route != "inhouse" or decision.answer is None:
        return None
    answer = decision.answer
    by_slug = {entry.slug: entry for entry in engine.load_catalog(session)}
    return {
        "content": answer.content,
        "recipes": [
            _card(by_slug[slug]).model_dump() for slug in answer.recipes if slug in by_slug
        ],
        "suggestions": answer.followups[:4],
        "actions": answer.actions,
        "sources": [],
        "mode": "local",
    }


def finish_turn(session: Session, turn: Turn, reply: dict[str, Any]) -> ChatResponse:
    """Lưu cặp tin nhắn (thành viên) và trả về câu trả lời hoàn chỉnh."""
    payload = turn.payload
    reply_payload = dict(reply)
    content = reply_payload.pop("content")
    now = datetime.now(UTC)
    user_payload = {"attachments": [meta.model_dump() for meta in turn.metas]}
    if turn.user_id is not None:
        conversation: AssistantConversation | None = None
        if turn.conversation_id is not None:
            conversation = session.get(AssistantConversation, turn.conversation_id)
        if conversation is None or conversation.user_id != turn.user_id:
            conversation = AssistantConversation(
                user_id=turn.user_id,
                title=turn.new_title or _title_from(payload.message, turn.metas, payload.language),
            )
            session.add(conversation)
            session.flush()
        user_message = AssistantMessage(
            conversation_id=conversation.id,
            role="user",
            content=payload.message,
            payload=user_payload,
            created_at=now,
        )
        assistant_message = AssistantMessage(
            conversation_id=conversation.id,
            role="assistant",
            content=content,
            payload=reply_payload,
            created_at=datetime.fromtimestamp(now.timestamp() + 0.001, UTC),
        )
        session.add_all([user_message, assistant_message])
        conversation.updated_at = now
        session.commit()
        session.refresh(user_message)
        session.refresh(assistant_message)
        return ChatResponse(
            conversation_id=conversation.id,
            title=conversation.title,
            user_message=_message_out(user_message),
            reply=_message_out(assistant_message),
        )

    transient_user = AssistantMessage(
        id=uuid4(), role="user", content=payload.message, payload=user_payload, created_at=now
    )
    transient_reply = AssistantMessage(
        id=uuid4(), role="assistant", content=content, payload=reply_payload, created_at=now
    )
    return ChatResponse(
        conversation_id=None,
        title=_title_from(payload.message, turn.metas, payload.language),
        user_message=_message_out(transient_user),
        reply=_message_out(transient_reply),
    )


def chat(session: Session, *, payload: ChatRequest, user: User | None) -> ChatResponse:
    turn = begin_turn(session, payload=payload, user=user)
    reply = turn.reply
    if reply is None:
        assert turn.draft is not None and turn.draft.ai_args is not None
        reply = _final_reply(turn.draft, ai.generate_reply(**turn.draft.ai_args))
    return finish_turn(session, turn, _for_listening(turn, reply))


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def stream_turn(turn: Turn, factory: sessionmaker[Session]) -> Iterator[str]:
    """Sự kiện SSE: `delta` (từng đoạn chữ AI vừa viết) rồi `done` (câu trả lời đã lưu)."""
    try:
        reply = turn.reply
        if reply is None:
            assert turn.draft is not None and turn.draft.ai_args is not None
            # Báo ngay cho giao diện biết đã nhận câu hỏi, trước cả khi AI viết chữ đầu tiên.
            yield _sse("start", {})
            parts: list[str] = []
            guard = identity.StreamGuard(turn.payload.language)
            voice = turn.payload.mode == "voice"
            for chunk in ai.stream_reply(**turn.draft.ai_args):
                text = guard.feed(chunk)
                if text:
                    parts.append(text)
                    yield _sse("delta", {"text": spoken.clean_chunk(text) if voice else text})
            tail = guard.close()
            if tail:
                parts.append(tail)
                yield _sse("delta", {"text": spoken.clean_chunk(tail) if voice else tail})
            reply = _final_reply(turn.draft, "".join(parts).strip() or None)
        with factory() as session:
            response = finish_turn(session, turn, _for_listening(turn, reply))
        yield _sse("done", response.model_dump(mode="json"))
    except Exception as exc:  # Không để lộ chi tiết lỗi qua luồng đã mở.
        logger.error("Assistant stream failed (%s).", type(exc).__name__)
        yield _sse("error", {"message": "Đã có lỗi xảy ra. Vui lòng thử lại."})


def list_conversations(
    session: Session, user: User, *, limit: int = 50
) -> list[ConversationSummary]:
    counts = (
        select(AssistantMessage.conversation_id, func.count().label("total"))
        .group_by(AssistantMessage.conversation_id)
        .subquery()
    )
    rows = session.execute(
        select(AssistantConversation, func.coalesce(counts.c.total, 0))
        .outerjoin(counts, counts.c.conversation_id == AssistantConversation.id)
        .where(AssistantConversation.user_id == user.id)
        .order_by(AssistantConversation.updated_at.desc())
        .limit(limit)
    ).all()
    previews: dict[UUID, str] = {}
    ids = [conversation.id for conversation, _ in rows]
    if ids:
        latest = session.execute(
            select(AssistantMessage.conversation_id, AssistantMessage.content)
            .where(AssistantMessage.conversation_id.in_(ids), AssistantMessage.role == "assistant")
            .order_by(AssistantMessage.created_at.desc())
        ).all()
        for conversation_id, content in latest:
            if conversation_id not in previews:
                plain = re.sub(r"[*_`#>-]", "", content)
                previews[conversation_id] = " ".join(plain.split())[:120]
    return [
        ConversationSummary(
            id=conversation.id,
            title=conversation.title,
            preview=previews.get(conversation.id, ""),
            message_count=int(total),
            created_at=conversation.created_at,
            updated_at=conversation.updated_at,
        )
        for conversation, total in rows
    ]


def conversation_detail(session: Session, user: User, conversation_id: UUID) -> ConversationDetail:
    conversation = _get_conversation(session, user, conversation_id)
    return ConversationDetail(
        id=conversation.id,
        title=conversation.title,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at,
        messages=[_message_out(message) for message in conversation.messages],
    )


def rename_conversation(
    session: Session, user: User, conversation_id: UUID, title: str
) -> ConversationSummary:
    conversation = _get_conversation(session, user, conversation_id)
    conversation.title = title
    session.commit()
    return next(item for item in list_conversations(session, user) if item.id == conversation.id)


def delete_conversation(session: Session, user: User, conversation_id: UUID) -> None:
    conversation = _get_conversation(session, user, conversation_id)
    session.delete(conversation)
    session.commit()


def clear_conversations(session: Session, user: User) -> None:
    for conversation in session.scalars(
        select(AssistantConversation).where(AssistantConversation.user_id == user.id)
    ):
        session.delete(conversation)
    session.commit()


def warm_up() -> None:
    """Khởi động: nạp sẵn danh mục món và chỉ mục tài liệu để câu chat đầu tiên trả lời ngay,
    xong rồi mới đồng bộ kho tri thức (việc nặng) để hai việc không tranh CPU với nhau."""
    from app.db.session import SessionLocal

    def run() -> None:
        try:
            with SessionLocal() as session:
                try:
                    # Tài liệu nền cho Chú Rồng: chỉ thêm bản còn thiếu, đồng bộ RAG ngay sau.
                    seed.seed_knowledge_documents(session)
                except Exception as exc:  # Bảng chưa sẵn sàng: lần khởi động sau thử lại.
                    session.rollback()
                    logger.warning("Assistant seed documents skipped (%s).", type(exc).__name__)
                engine.load_catalog(session)
                rag.load_index(session)
                bind = session.get_bind()
        except Exception as exc:  # Chỉ là tối ưu: lỗi thì lần chat đầu tự nạp.
            logger.warning("Assistant warm-up failed (%s).", type(exc).__name__)
            return
        try:
            knowledge.ensure_fresh(bind, force=True)
        except Exception as exc:  # Lỗi CSDL không chặn ứng dụng; lần chat sau sẽ thử lại.
            logger.warning("Knowledge sync could not start (%s).", type(exc).__name__)

    threading.Thread(target=run, daemon=True, name="assistant-warm-up").start()
