"""Bối cảnh "đang nấu món X, ở bước Y" cho câu hỏi khi vào bếp ("bước này làm gì", "còn bao lâu",
"thay nước mắm bằng gì", "lửa to hay nhỏ").

Bộ máy nội bộ trả lời thẳng từ công thức; khi có AI thì khối <dang_nau> giúp AI trả lời đúng
công thức đó (định lượng, thời gian, mức lửa) thay vì nói chung chung.
"""

from __future__ import annotations

import random
import re
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.modules.assistant.engine import PREP_STEP_TYPES
from app.modules.cooking.durations import step_seconds
from app.modules.recipes.models import Recipe
from app.modules.recipes.search import normalize_search

STEP_PROMPT_CHARS = 320
MAX_PROMPT_STEPS = 30


@dataclass(frozen=True, slots=True)
class Ingredient:
    name: str
    amount: str
    note: str

    @property
    def norm(self) -> str:
        return normalize_search(self.name)


@dataclass(frozen=True, slots=True)
class CookContext:
    slug: str
    name: str
    servings: int
    prep_minutes: int
    cook_minutes: int
    ingredients: tuple[Ingredient, ...]
    # Bước sơ chế rồi bước nấu, đúng thứ tự trang công thức/chế độ vào bếp hiển thị.
    steps: tuple[str, ...]
    prep_count: int
    tip: str
    step_index: int | None

    def step(self, index: int | None) -> str | None:
        if index is None or not 0 <= index < len(self.steps):
            return None
        return self.steps[index]

    @property
    def current(self) -> str | None:
        return self.step(self.step_index)

    @property
    def next(self) -> str | None:
        return self.step(self.step_index + 1) if self.step_index is not None else None

    @property
    def previous(self) -> str | None:
        return self.step(self.step_index - 1) if self.step_index else None


def _amount(value: Decimal | None, unit: str, language: str) -> str:
    if value is None:
        return unit.strip()
    number = format(value.normalize(), "f")
    if "." in number:
        number = number.rstrip("0").rstrip(".")
    if language == "vi":
        number = number.replace(".", ",")
    return f"{number} {unit}".strip()


def load(
    session: Session, slug: str, step_index: int | None, language: str = "vi"
) -> CookContext | None:
    recipe = session.scalar(
        select(Recipe)
        .where(Recipe.slug == slug, Recipe.status == "published")
        .options(selectinload(Recipe.ingredients), selectinload(Recipe.steps))
    )
    if recipe is None:
        return None
    ordered = sorted(recipe.steps, key=lambda step: step.position)
    prep = [step.content for step in ordered if step.step_type in PREP_STEP_TYPES]
    cook = [step.content for step in ordered if step.step_type not in PREP_STEP_TYPES]
    steps = tuple(text.strip() for text in [*prep, *cook] if text.strip())
    ingredients = tuple(
        Ingredient(
            name=item.name,
            amount=_amount(item.amount, item.unit, language),
            note=(item.note or "").strip(),
        )
        for item in sorted(recipe.ingredients, key=lambda item: item.position)
    )
    index = step_index if step_index is not None and 0 <= step_index < len(steps) else None
    return CookContext(
        slug=recipe.slug,
        name=recipe.name,
        servings=recipe.base_servings,
        prep_minutes=recipe.prep_minutes,
        cook_minutes=recipe.cook_minutes,
        ingredients=ingredients,
        steps=steps,
        prep_count=len(prep),
        tip=(recipe.tip or "").strip(),
        step_index=index,
    )


# ---------------------------------------------------------------------------
# Khối bối cảnh cho AI.
# ---------------------------------------------------------------------------
def prompt_block(context: CookContext) -> str:
    lines = [
        f'<dang_nau mon="{context.name}">',
        f"Khẩu phần gốc {context.servings} người; sơ chế {context.prep_minutes} phút, nấu "
        f"{context.cook_minutes} phút.",
        "Nguyên liệu: "
        + "; ".join(f"{item.name}: {item.amount}" for item in context.ingredients[:40]),
        "Các bước (sơ chế rồi nấu):",
    ]
    for index, text in enumerate(context.steps[:MAX_PROMPT_STEPS]):
        kind = "sơ chế" if index < context.prep_count else "nấu"
        marker = " ← ĐANG LÀM" if index == context.step_index else ""
        lines.append(f"{index + 1}. [{kind}] {text[:STEP_PROMPT_CHARS]}{marker}")
    if context.tip:
        lines.append(f"Mẹo của công thức: {context.tip[:400]}")
    position = (
        f"Người dùng đang làm bước {context.step_index + 1}/{len(context.steps)}."
        if context.step_index is not None
        else "Chưa rõ người dùng đang ở bước nào."
    )
    lines.append(
        f"{position} Trả lời dựa đúng công thức này: bước đang làm, bước kế tiếp, thời gian, mức "
        "lửa, định lượng. Hỏi thay nguyên liệu thì gợi ý thứ dễ tìm và nói ngắn nó đổi vị thế "
        "nào. Không gợi ý món khác.</dang_nau>"
    )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Trả lời nội bộ (không có AI).
# ---------------------------------------------------------------------------
SUBSTITUTES: dict[str, tuple[str, str]] = {
    "nuoc mam": (
        "muối pha chút đường, hoặc nước tương; nêm từng ít một rồi nếm lại",
        "salt with a pinch of sugar, or soy sauce; add a little at a time",
    ),
    "me": (
        "chanh, giấm, sấu hoặc cà chua xanh; cho sau cùng rồi nếm dần",
        "lime juice, vinegar or green tomato; add at the end and taste as you go",
    ),
    "duong phen": ("đường cát, dùng ít hơn một chút", "regular sugar, slightly less"),
    "duong": ("mật ong hoặc đường phèn, dùng ít hơn", "honey, a little less"),
    "hanh tim": ("hành tây hoặc phần trắng hành lá", "onion or the white part of scallions"),
    "toi": ("hành tím, hoặc chút tỏi bột", "shallots, or a little garlic powder"),
    "ngo gai": ("ngò rí", "cilantro"),
    "rau ngo": ("ngò gai hoặc ngò rí", "culantro or cilantro"),
    "rau ram": ("húng quế hoặc ngò rí", "basil or cilantro"),
    "dau an": ("mỡ nước hoặc dầu ô liu nhẹ", "lard or a light olive oil"),
    "hat nem": ("chút muối với đường, hoặc nước luộc xương", "salt with a little sugar, or stock"),
    "bot ngot": ("chút đường, hoặc nước luộc xương", "a pinch of sugar, or stock"),
    "dau hao": ("nước tương pha chút đường", "soy sauce with a little sugar"),
    "nuoc tuong": ("nước mắm pha loãng, dùng ít hơn", "diluted fish sauce, a little less"),
    "giam": ("nước cốt chanh hoặc nước me", "lime juice or tamarind water"),
    "chanh": ("giấm hoặc nước me", "vinegar or tamarind water"),
    "nuoc dua": (
        "sữa tươi không đường pha chút nước, vị béo nhẹ hơn",
        "unsweetened milk with a little water",
    ),
    "gung": ("riềng, dùng ít hơn vì cay nồng hơn", "galangal, a little less"),
    "sa": ("vỏ chanh bào, dùng rất ít", "a little grated lime zest"),
    "ot": ("tiêu hoặc tương ớt", "black pepper or chili sauce"),
}

_SUB = re.compile(
    r"\b(thay|thay the|khong co|thieu|substitut\w*|instead|replace|out of|don t have|"
    r"do not have|swap)\b|\bhet\b.*\b(roi|thi|mat)\b"
)
_AMOUNT = re.compile(
    r"\b(bao nhieu|may (gam|muong|thia|chen|bat|qua|cu|trai)|how much|how many|amount)\b"
)
_HEAT = re.compile(r"\b(lua|heat|flame|stove|burner)\b")
_TIME = re.compile(
    r"\b(bao lau|may phut|bao nhieu phut|bao nhieu tieng|mat bao|con bao|how long|minutes)\b"
)
_NEXT = re.compile(r"\b(tiep theo|tiep|sau do|ke tiep|buoc sau|next|then what|after this)\b")
_PREVIOUS = re.compile(r"\b(buoc truoc|vua roi|luc nay|previous|last step|before this)\b")
_INGREDIENTS = re.compile(
    r"\b(nguyen lieu|can nhung gi|can gi|can nhung|ingredients|what do i need)\b"
)
_CURRENT = re.compile(
    r"\b(buoc nay|dang lam|bay gio|lam gi|lam sao|the nao|nhac lai|doc lai|this step|what do i do|"
    r"repeat|current step|now)\b"
)
_ALL_STEPS = re.compile(
    r"\b(tat ca|toan bo|het cac|cac buoc|doc het|all (the )?steps|every step)\b"
)
_HEAT_CLAUSE = re.compile(r"[^,.;:]*\b(lửa|liu riu|sôi lăn tăn)\b[^,.;]*", re.IGNORECASE)

_OPENERS = {
    "vi": {
        "current": ["Giờ mình", "Bước này bạn", "Lúc này mình", "Việc bây giờ là"],
        "next": ["Tiếp theo là", "Xong bước này thì", "Bước sau:", "Kế đến mình"],
        "previous": ["Bước trước là", "Vừa rồi mình", "Lúc nãy là"],
    },
    "en": {
        "current": ["Right now,", "For this step,", "At this point,"],
        "next": ["Next up:", "After this,", "Then"],
        "previous": ["The step before was:", "Just before this:"],
    },
}


def _pick(options: list[str], last_reply: str) -> str:
    fresh = [option for option in options if not last_reply.startswith(option)]
    return random.choice(fresh or options)


def _lower_first(text: str) -> str:
    return text[:1].lower() + text[1:] if text[:1].isupper() and not text[1:2].isupper() else text


def _say(kind: str, step: str, language: str, last_reply: str) -> str:
    opener = _pick(_OPENERS["en" if language == "en" else "vi"][kind], last_reply)
    body = step.rstrip(" .")
    if opener.endswith(":"):
        return f"{opener} {body}."
    return f"{opener} {_lower_first(body)}."


def _mentioned(context: CookContext, norm: str) -> Ingredient | None:
    best: Ingredient | None = None
    for item in context.ingredients:
        name = item.norm
        # "Cá lóc làm sạch" khớp khi người dùng nói "cá lóc"; ưu tiên tên dài khớp nhiều hơn.
        words = name.split()
        head = " ".join(words[:2]) if len(words) > 2 else name
        matched = bool(head) and re.search(rf"\b{re.escape(head)}\b", norm) is not None
        if matched and (best is None or len(name) > len(best.norm)):
            best = item
    return best


def _substitute_key(norm: str, item: Ingredient | None) -> str | None:
    keys = sorted(SUBSTITUTES, key=len, reverse=True)
    if item is not None:
        for key in keys:
            if re.search(rf"\b{re.escape(key)}\b", item.norm):
                return key
    for key in keys:
        if re.search(rf"\b{re.escape(key)}\b", norm):
            return key
    return None


def _minutes(seconds: int, language: str) -> str:
    if seconds % 3600 == 0:
        hours = seconds // 3600
        return f"{hours} hour{'s' if hours > 1 else ''}" if language == "en" else f"{hours} giờ"
    if seconds >= 60:
        minutes = round(seconds / 60)
        return (
            f"{minutes} minute{'s' if minutes > 1 else ''}"
            if language == "en"
            else (f"{minutes} phút")
        )
    return f"{seconds} seconds" if language == "en" else f"{seconds} giây"


def answer(context: CookContext, message: str, language: str, last_reply: str = "") -> str | None:
    """Câu trả lời ngắn từ chính công thức, hoặc None khi câu hỏi không thuộc bối cảnh đang nấu."""
    en = language == "en"
    norm = normalize_search(message)
    item = _mentioned(context, norm)

    if _SUB.search(norm) and (item is not None or _substitute_key(norm, None)):
        key = _substitute_key(norm, item)
        label = item.name if item is not None else (key or "")
        if key is not None:
            idea = SUBSTITUTES[key][1 if en else 0]
            return (
                f"Instead of {label.lower()}, you can use {idea}."
                if en
                else f"Không có {label.lower()} thì bạn dùng {idea}."
            )
        return (
            f"I don't have a reliable swap for {label.lower()} in this recipe; "
            "a similar ingredient you have on hand will do, just taste as you go."
            if en
            else f"Món này mình chưa có cách thay {label.lower()} chắc chắn; bạn dùng thứ gần "
            "giống nhất đang có rồi nếm dần nhé."
        )

    if item is not None and _AMOUNT.search(norm):
        return (
            f"This recipe uses {item.amount} of {item.name.lower()} for {context.servings} people."
            if en
            else f"Công thức này dùng {item.amount} {item.name.lower()} cho {context.servings} "
            "người."
        )

    if (_ALL_STEPS.search(norm) and "buoc" in norm) or re.search(r"\b(all|every) steps?\b", norm):
        numbered = [
            f"{'Step' if en else 'Bước'} {index + 1}: {text.rstrip(' .')}."
            for index, text in enumerate(context.steps)
        ]
        return " ".join(numbered)

    current = context.current
    if _HEAT.search(norm):
        for step in (current, context.next):
            clause = _HEAT_CLAUSE.search(step or "")
            if clause:
                said = clause.group(0).strip()
                return (
                    f"The recipe says: {said}." if en else f"Công thức ghi: {_lower_first(said)}."
                )
        if current and re.search(r"\bsôi\b", current):
            return (
                "Use high heat to bring it to a boil, then turn it down to medium."
                if en
                else "Để lửa to cho nhanh sôi, sôi rồi thì hạ lửa vừa cho khỏi trào."
            )
        return (
            "This step doesn't say; keep it at medium, and lower it if it starts to catch."
            if en
            else "Bước này không ghi mức lửa; bạn để lửa vừa, thấy cháy cạnh hay sôi mạnh thì hạ "
            "nhỏ lại."
        )

    if _TIME.search(norm):
        total = (
            f"The whole dish takes about {context.prep_minutes + context.cook_minutes} minutes."
            if en
            else f"Cả món mất khoảng {context.prep_minutes + context.cook_minutes} phút."
        )
        durations = sorted(step_seconds(current)) if current else []
        if durations:
            low, high = durations[0], durations[-1]
            span = (
                _minutes(low, language)
                if low == high
                else f"{_minutes(low, language).split()[0]} {'to' if en else 'đến'} "
                f"{_minutes(high, language)}"
            )
            return (
                f"This step takes about {span}. {total}"
                if en
                else f"Bước này khoảng {span}. {total}"
            )
        return total

    if _PREVIOUS.search(norm) and context.previous:
        return _say("previous", context.previous, language, last_reply)

    if _NEXT.search(norm):
        if context.next:
            return _say("next", context.next, language, last_reply)
        if context.step_index is not None:
            return (
                "That was the last step. Plate it up and enjoy!"
                if en
                else "Đây là bước cuối rồi, bạn bày ra và ăn thôi!"
            )

    if _INGREDIENTS.search(norm):
        names = [ingredient.name.lower() for ingredient in context.ingredients]
        head = ", ".join(names[:6])
        more = len(names) - 6
        if en:
            rest = f", and {more} more" if more > 0 else ""
            return f"You'll need {head}{rest}."
        rest = f" và {more} thứ nữa" if more > 0 else ""
        return f"Bạn cần {head}{rest}."

    if _CURRENT.search(norm):
        if current:
            return _say("current", current, language, last_reply)
        if context.steps:
            return _say("current", context.steps[0], language, last_reply)
    return None
