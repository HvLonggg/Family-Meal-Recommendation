"""Chế độ giọng nói: câu trả lời để nghe chứ không phải để đọc.

Dùng chung cho AI (khối chỉ dẫn trong prompt hệ thống) và bộ máy nội bộ (chuyển câu trả lời
dạng chữ thành vài câu nói tự nhiên: bỏ markdown/danh sách/emoji/đường dẫn, đọc số và đơn vị).
"""

from __future__ import annotations

import re
import unicodedata

from app.modules.recipes.search import normalize_search

MAX_WORDS = 60
# Người dùng xin đọc đủ các bước/nguyên liệu: cho phép dài hơn nhưng vẫn có trần.
LONG_MAX_WORDS = 220

VOICE_BLOCK = {
    "vi": (
        "<che_do_giong_noi>Câu trả lời sẽ được ĐỌC THÀNH TIẾNG cho người đang nấu, tay bận, mắt "
        "không nhìn màn hình. Quy tắc này thay cho mọi quy tắc định dạng khác:\n"
        "- Nói 1 đến 3 câu ngắn, tự nhiên như người bên cạnh bếp; tối đa khoảng 60 từ, trừ khi "
        "người dùng xin đọc đủ các bước hay nguyên liệu.\n"
        "- Không markdown, không in đậm, không gạch đầu dòng, không đánh số dạng danh sách, không "
        "bảng, không emoji, không đường dẫn, không ghi số đoạn nguồn trong ngoặc vuông.\n"
        '- Viết số và đơn vị cho dễ nghe: "200 gam", "2 thìa canh", "10 đến 15 phút", '
        '"180 độ C"; không viết tắt g, ml, tbsp.\n'
        "- Trả lời thẳng ý chính ngay câu đầu. Đổi cách diễn đạt, không lặp câu mở đầu hay câu "
        "kết rập khuôn của các lượt trước.\n"
        "- Chỉ hỏi lại một câu ngắn khi thật sự cần để làm tiếp; còn lại nói xong là dừng.\n"
        "</che_do_giong_noi>"
    ),
    "en": (
        "<che_do_giong_noi>The answer will be SPOKEN ALOUD to someone cooking, hands busy, not "
        "looking at the screen. These rules override every formatting rule:\n"
        "- Say 1 to 3 short natural sentences, at most about 60 words, unless the user asked for "
        "all the steps or ingredients.\n"
        "- No markdown, bold, bullets, numbered lists, tables, emoji, links or [n] citations.\n"
        '- Write numbers and units to be heard: "200 grams", "2 tablespoons", "10 to 15 '
        'minutes"; no abbreviations like g, ml, tbsp.\n'
        "- Lead with the answer. Vary your wording; never reuse stock openers or closers.\n"
        "- Only ask a brief follow-up question when it is genuinely needed; otherwise stop.\n"
        "</che_do_giong_noi>"
    ),
}

_LONG_ASK = re.compile(
    r"\b(tat ca|toan bo|het cac|du cac|day du|tung buoc|cac buoc|doc het|doc lai het|"
    r"all (the )?steps|every step|full recipe|all (the )?ingredients|step by step)\b"
)


def wants_long(message: str) -> bool:
    return bool(_LONG_ASK.search(normalize_search(message)))


# ---------------------------------------------------------------------------
# Làm sạch chữ để đọc.
# ---------------------------------------------------------------------------
_LINK = re.compile(r"!?\[([^\]\n]*)\]\([^)\n]*\)")
_URL = re.compile(r"(https?://|www\.)\S+", re.IGNORECASE)
_CITATION = re.compile(r"\s?\[\d+(?:\s*,\s*\d+)*\]")
_CODE = re.compile(r"`+([^`]*)`+")
_BOLD_HEADING = re.compile(r"^\s*\*\*[^*\n]{1,40}\*\*\s*:?\s*$", re.MULTILINE)
_EMPHASIS = re.compile(r"(\*\*|__|\*|~~)")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s*", re.MULTILINE)
_QUOTE = re.compile(r"^\s*>\s?", re.MULTILINE)
_BULLET = re.compile(r"^\s*(?:[-*+•·]|\d{1,2}[.)])\s+", re.MULTILINE)
_TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{2,}.*$", re.MULTILINE)
_SENTENCE_END = re.compile(r"(?<=[.!?…])\s+")
_RANGE = re.compile(r"(\d)\s*[–—-]\s*(\d)")
_FRACTIONS = {"1/2": "nửa", "1/3": "một phần ba", "1/4": "một phần tư", "3/4": "ba phần tư"}
_FRACTIONS_EN = {"1/2": "half", "1/3": "a third", "1/4": "a quarter", "3/4": "three quarters"}
_UNITS = {
    "vi": {
        "kg": "ki lô gam",
        "g": "gam",
        "gr": "gam",
        "mg": "mi li gam",
        "ml": "mi li lít",
        "l": "lít",
        "cm": "xen ti mét",
        "mm": "mi li mét",
        "tbsp": "thìa canh",
        "tsp": "thìa cà phê",
        "°c": "độ C",
        "độ c": "độ C",
        "h": "giờ",
        "p": "phút",
        "%": "phần trăm",
    },
    "en": {
        "kg": "kilograms",
        "g": "grams",
        "gr": "grams",
        "mg": "milligrams",
        "ml": "milliliters",
        "l": "liters",
        "cm": "centimeters",
        "mm": "millimeters",
        "tbsp": "tablespoons",
        "tsp": "teaspoons",
        "°c": "degrees Celsius",
        "h": "hours",
        "%": "percent",
    },
}
_UNIT = re.compile(r"(\d)\s?(kg|mg|ml|gr|g|l|cm|mm|tbsp|tsp|°c|°C|h|p|%)(?![\wÀ-ỹ])")


def _is_emoji(char: str) -> bool:
    category = unicodedata.category(char)
    if char in "\u200d\ufe0f\ufe0e\u20e3":
        return True
    # Biểu tượng/emoji; giữ ký hiệu thường gặp trong công thức như "°".
    return category in ("So", "Sk") and ord(char) >= 0x2100


def _units(text: str, language: str) -> str:
    table = _UNITS["en" if language == "en" else "vi"]

    def replace(match: re.Match[str]) -> str:
        unit = match.group(2).lower()
        word = table.get(unit)
        return f"{match.group(1)} {word}" if word else match.group(0)

    text = _UNIT.sub(replace, text)
    fractions = _FRACTIONS_EN if language == "en" else _FRACTIONS
    for raw, word in fractions.items():
        text = re.sub(rf"(?<![\d/]){re.escape(raw)}(?![\d/])", word, text)
    joiner = " to " if language == "en" else " đến "
    return _RANGE.sub(lambda m: f"{m.group(1)}{joiner}{m.group(2)}", text)


def clean_text(text: str, language: str = "vi") -> str:
    """Bỏ mọi thứ không đọc được thành tiếng; danh sách thành các câu nối tiếp."""
    # Dòng chỉ có chữ in đậm ("**Sơ chế**") là tiêu đề mục: nhìn thì hữu ích, nghe thì thừa.
    text = _BOLD_HEADING.sub("", text)
    text = text.replace(" · ", ", ").replace(" — ", ", ").replace(" – ", ", ")
    text = _LINK.sub(r"\1", text)
    text = _URL.sub("", text)
    text = _CITATION.sub("", text)
    text = _CODE.sub(r"\1", text)
    text = _TABLE_RULE.sub("", text)
    text = _HEADING.sub("", text)
    text = _QUOTE.sub("", text)
    text = _BULLET.sub("", text)
    text = _EMPHASIS.sub("", text)
    text = "".join(char for char in text if not _is_emoji(char))
    sentences: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if "|" in line:
            # Dòng bảng: đọc các ô thành một câu.
            line = ", ".join(cell.strip() for cell in line.split("|") if cell.strip())
        line = " ".join(line.split()).strip(" -–—:;,")
        if not line:
            continue
        if line[-1] not in ".!?…":
            line += "."
        sentences.append(line)
    spoken = " ".join(sentences)
    spoken = re.sub(r"\s+([,.!?…])", r"\1", spoken)
    return _units(spoken, language).strip()


def sentences(text: str) -> list[str]:
    return [part.strip() for part in _SENTENCE_END.split(text) if part.strip()]


def trim(text: str, max_words: int) -> str:
    """Giữ các câu đầu trong giới hạn từ; câu đầu quá dài thì cắt ở ranh giới từ."""
    kept: list[str] = []
    count = 0
    for sentence in sentences(text):
        words = len(sentence.split())
        if kept and count + words > max_words:
            break
        if not kept and words > max_words:
            cut = " ".join(sentence.split()[:max_words]).rstrip(",;:")
            return cut + ("" if cut[-1:] in ".!?…" else ".")
        kept.append(sentence)
        count += words
        if len(kept) >= 3 and max_words <= MAX_WORDS:
            break
    return " ".join(kept)


def to_speech(text: str, language: str = "vi", *, message: str = "") -> str:
    limit = LONG_MAX_WORDS if message and wants_long(message) else MAX_WORDS
    cleaned = clean_text(text, language)
    if limit == LONG_MAX_WORDS:
        return trim(cleaned, limit) if len(cleaned.split()) > limit else cleaned
    return trim(cleaned, limit)


def clean_chunk(text: str) -> str:
    """Làm sạch nhẹ từng đoạn chữ khi phát luồng (bản cuối cùng mới được làm sạch đầy đủ)."""
    return _EMPHASIS.sub("", text).replace("#", "")
