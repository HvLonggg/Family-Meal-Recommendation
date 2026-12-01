"""Mẹo bếp và cách xử lý sự cố (cơm nhão, rau thâm, thịt kho khô…) cho bộ máy nội bộ.

Nguồn duy nhất là tài liệu nền ``meo-xu-ly-su-co-khi-nau.md``: tài liệu đó cũng được nạp vào kho
tri thức RAG cho AI, còn ở đây được đọc thành từng mục để trả lời ngay khi không có AI.

So khớp theo cả cụm từ khóa và có phân biệt dấu khi người dùng gõ có dấu: "kho" (kho thịt) khác
"khô", "bị" khác "bí" — bỏ dấu rồi so là nguồn gốc của nhiều câu trả lời lạc đề.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from app.modules.recipes.search import normalize_search

SOURCE = (
    Path(__file__).resolve().parents[2] / "data" / "assistant_seed" / "meo-xu-ly-su-co-khi-nau.md"
)
_WORD = re.compile(r"\w+", re.UNICODE)


@dataclass(frozen=True, slots=True)
class Tip:
    title: str
    # Mỗi từ khóa là bộ từ (có dấu, viết thường); khớp khi đủ mọi từ trong câu hỏi.
    keywords: tuple[tuple[str, ...], ...]
    intro: str
    bullets: tuple[str, ...]
    slugs: tuple[str, ...]

    def text(self) -> str:
        lines = [self.intro] if self.intro else []
        lines.extend(f"- {bullet}" for bullet in self.bullets)
        return "\n".join(lines)


def words(text: str) -> list[str]:
    """Từ viết thường, giữ dấu (dạng NFC)."""
    return _WORD.findall(unicodedata.normalize("NFC", text).lower())


def has_accents(text: str) -> bool:
    """Người dùng gõ tiếng Việt có dấu (khi đó mới tin được dấu để phân biệt từ)."""
    decomposed = unicodedata.normalize("NFD", text.lower())
    return "đ" in text.lower() or any(unicodedata.combining(char) for char in decomposed)


def parse(text: str) -> list[Tip]:
    tips: list[Tip] = []
    for block in re.split(r"^## ", text, flags=re.MULTILINE)[1:]:
        lines = [line.strip() for line in block.strip().splitlines() if line.strip()]
        title, body = lines[0], lines[1:]
        keywords: list[tuple[str, ...]] = []
        slugs: list[str] = []
        intro: list[str] = []
        bullets: list[str] = []
        for line in body:
            if line.startswith("Từ khóa:"):
                keywords.extend(
                    tuple(words(item)) for item in line.split(":", 1)[1].split(",") if item.strip()
                )
            elif line.startswith("Món:"):
                slugs.extend(item.strip() for item in line.split(":", 1)[1].split(",") if item)
            elif line.startswith("- "):
                bullets.append(line[2:].strip())
            elif not bullets:
                intro.append(line)
        tips.append(Tip(title, tuple(keywords), " ".join(intro), tuple(bullets), tuple(slugs)))
    return tips


@lru_cache(maxsize=1)
def load() -> tuple[Tip, ...]:
    try:
        return tuple(parse(SOURCE.read_text(encoding="utf-8")))
    except OSError:
        return ()


def _score(tip: Tip, accented: set[str], plain: set[str], strict: bool) -> int:
    best = 0
    for keyword in tip.keywords:
        if strict:
            hit = all(word in accented for word in keyword)
        else:
            hit = all(normalize_search(word) in plain for word in keyword)
        if hit:
            best = max(best, len(keyword))
    return best


def find(message: str, *, limit: int = 1) -> list[Tip]:
    """Các mục khớp nhất (cần khớp trọn một cụm từ khóa ít nhất hai từ)."""
    strict = has_accents(message)
    accented = set(words(message))
    plain = set(normalize_search(message).split())
    scored = [
        (_score(tip, accented, plain, strict), index, tip) for index, tip in enumerate(load())
    ]
    ranked = sorted((item for item in scored if item[0] >= 2), key=lambda item: (-item[0], item[1]))
    return [tip for _, _, tip in ranked[:limit]]
