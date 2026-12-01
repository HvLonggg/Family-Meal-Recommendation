"""Bộ máy trò chuyện nội bộ của Chú Rồng: hiểu câu hỏi về món ăn bằng luật + kho món.

Chạy hoàn toàn trong máy chủ, không gọi dịch vụ ngoài. Khi có Claude API, kết quả lọc món
ở đây còn được dùng làm ngữ cảnh để câu trả lời của AI luôn bám đúng kho món Bếp Việt.
"""

from __future__ import annotations

import random
import re
from dataclasses import dataclass, field, replace
from datetime import datetime
from functools import lru_cache
from typing import Any, Literal
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.modules.assistant import tips, traits
from app.modules.assistant.phrases import SUGGESTIONS, TEXT, TOPIC_TEXT, Language
from app.modules.assistant.profile import topic_reply
from app.modules.assistant.warm_cache import StaleWhileRevalidate

__all__ = ["Language", "RecipeEntry", "normalize_search"]
from app.modules.recipes.models import Recipe
from app.modules.recipes.search import normalize_search

VIETNAM = ZoneInfo("Asia/Ho_Chi_Minh")


@dataclass(frozen=True, slots=True)
class RecipeEntry:
    slug: str
    name: str
    excerpt: str
    region: str
    category: str
    difficulty: str
    minutes: int
    servings: int
    image_path: str
    name_norm: str
    text_norm: str
    ingredient_text: str
    ingredients: tuple[str, ...]
    meal_types: tuple[str, ...]
    methods: tuple[str, ...]
    spicy: int
    # Lời mô tả, cách dùng, mẹo (đã bỏ dấu) để nhận ra vị "ngọt thanh", "đậm đà"…
    detail_norm: str = ""
    # Ước lượng ml dầu/mỡ cho một khẩu phần (từ danh sách nguyên liệu).
    oil_ml: float = 0.0
    # Tên gọi khác ("Thịt kho tàu" của "Thịt kho trứng") và bản đã bỏ dấu để so khớp.
    aliases: tuple[str, ...] = ()
    alias_norms: tuple[str, ...] = ()
    # Các bước sơ chế, các bước nấu và mẹo của công thức (để trả lời "cách làm" đủ bước).
    prep_steps: tuple[str, ...] = ()
    steps: tuple[str, ...] = ()
    tips: tuple[str, ...] = ()


@dataclass(slots=True)
class Intent:
    kind: str = "fallback"
    meal: str | None = None
    regions: set[str] = field(default_factory=set)
    categories: set[str] = field(default_factory=set)
    max_minutes: int | None = None
    easy: bool = False
    include: list[str] = field(default_factory=list)
    exclude: list[str] = field(default_factory=list)
    # Phần "exclude" chính người dùng nói trong tin nhắn (không gồm Cài đặt/ghi nhớ): chỉ phần
    # này được nhắc lại trong câu trả lời; kiêng/dị ứng đã lưu thì lọc âm thầm.
    said_exclude: list[str] = field(default_factory=list)
    methods: set[str] = field(default_factory=set)
    servings: int | None = None
    not_spicy: bool = False
    full_meal: bool = False
    recipe: RecipeEntry | None = None
    candidates: list[RecipeEntry] = field(default_factory=list)
    topic: str | None = None
    # Yêu cầu vị/cách nấu: "low_oil", "light_sweet"… (xem traits.py).
    traits: list[str] = field(default_factory=list)
    # Ưu tiên nhẹ từ cài đặt tài khoản (không phải bộ lọc cứng).
    prefer_regions: set[str] = field(default_factory=set)
    gentle: bool = False
    # Mẹo bếp khớp câu hỏi kỹ thuật/xử lý sự cố ("cơm bị nhão", "thịt kho không bị khô").
    tip: tips.Tip | None = None
    # Chế độ ăn theo tình trạng sức khỏe: "diabetes", "weight", "pressure", "gout".
    diet: str | None = None
    # Thực đơn nhiều ngày: số ngày và ngân sách (đồng) nếu người dùng nêu.
    plan_days: int | None = None
    budget: int | None = None
    thrifty: bool = False
    # Tên món người dùng hỏi cách nấu nhưng kho chưa có (giữ cách viết của người dùng).
    dish: str = ""
    # Tên gọi khác người dùng dùng cho món tìm thấy ("thịt kho tàu").
    alias: str = ""


@dataclass(slots=True)
class EngineReply:
    content: str
    recipes: list[RecipeEntry] = field(default_factory=list)
    suggestions: list[str] = field(default_factory=list)
    actions: list[dict[str, str]] = field(default_factory=list)
    intent: Intent = field(default_factory=Intent)


# ---------------------------------------------------------------------------
# Kho món trong bộ nhớ, tự làm mới khi số món hoặc thời điểm cập nhật thay đổi.
# ---------------------------------------------------------------------------
_cache: StaleWhileRevalidate[list[RecipeEntry]] = StaleWhileRevalidate("recipe-catalog")


def reset_catalog_cache() -> None:
    _cache.reset()


def _norm(value: str) -> str:
    return normalize_search(value)


# Tránh nhầm từ khóa sau khi bỏ dấu, như "trứng gà" với "gà".
# không phải cá… Gộp thành một từ trước khi so khớp nguyên liệu.
COMPOUNDS = {
    "trung ga": "trungga",
    "trung vit": "trungvit",
    "trung cut": "trungcut",
    "trung vit lon": "trungvitlon",
    "nuoc dung ga": "nuocdungga",
    "hat nem ga": "hatnemga",
    "bot nem ga": "botnemga",
    "mo ga": "moga",
    "bo cau": "bocau",
    # "nấm đùi gà" là nấm; giữ chữ "nam" để vẫn khớp khi người dùng tìm nấm.
    "nam dui ga": "nam namduiga",
    "bo thuc vat": "bobeo",
    "bo lat": "bobeo",
    "ca chua": "cachua",
    "ca rot": "carot",
    "ca tim": "catim",
    "ca phao": "caphao",
    "ca bung": "cabung",
    "ca ri": "cari",
    "ca phe": "caphe",
    "ca cao": "cacao",
    "ca phao muoi": "caphao",
    "nam bo": "nambo",
    "mien nam": "miennam",
    "mi chinh": "michinh",
    "bot mi": "botmi",
    "rau muong": "raumuong",
    "khoai tay": "khoaitay",
    "dau phu": "dauphu",
    "dau hu": "dauphu",
    "tau hu": "dauphu",
}
_COMPOUND_PATTERN = re.compile(
    r"(?:^| )(" + "|".join(sorted(map(re.escape, COMPOUNDS), key=len, reverse=True)) + r")(?= |$)"
)


def _fuse(text: str) -> str:
    return _COMPOUND_PATTERN.sub(lambda match: " " + COMPOUNDS[match.group(1)], text).strip()


# Từ chỉ món/nguyên liệu trùng chữ với từ thường sau khi bỏ dấu: "của"/"cua", "bị"/"bí",
# "lớn"/"lợn", "phố"/"phở", "nam" (miền Nam)/"nấm"… Khi người dùng gõ có dấu, chỉ đúng các dạng
# có dấu dưới đây mới được hiểu là món/nguyên liệu; dạng khác bị che đi trước khi so khớp.
HOMOGRAPHS: dict[str, frozenset[str]] = {
    key: frozenset(value.split())
    for key, value in {
        "ga": "gà",
        "bo": "bò bồ",
        "ca": "cá cà",
        "tom": "tôm",
        "cua": "cua",
        "muc": "mực",
        "trung": "trứng",
        "nam": "nấm",
        "vit": "vịt",
        "ech": "ếch",
        "oc": "ốc",
        "hen": "hến",
        "heo": "heo",
        "lon": "lợn",
        "suon": "sườn",
        "bi": "bí",
        "cai": "cải",
        "gao": "gạo",
        "bun": "bún",
        "mi": "mì mỳ",
        "ngheu": "nghêu",
        "ngao": "ngao",
        "an": "ăn",
        "com": "cơm",
        "mon": "món",
        "nau": "nấu",
        "che": "chè",
        "pho": "phở",
        "canh": "canh",
        "lau": "lẩu",
        "ran": "rán",
        "chien": "chiên",
        "ham": "hầm",
        "goi": "gỏi",
        "kho": "kho khô",
        "banh": "bánh",
        "thit": "thịt",
        "xoi": "xôi",
        "chao": "cháo chảo",
        "bep": "bếp",
        "nuong": "nướng",
        "hap": "hấp",
        "luoc": "luộc",
        "xao": "xào",
    }.items()
}


def masked_norm(message: str) -> str:
    """Như ``_norm`` nhưng che các từ trùng chữ không phải món (chỉ khi câu được gõ có dấu)."""
    if not tips.has_accents(message):
        return _norm(message)
    parts: list[str] = []
    for word in tips.words(message):
        plain = _norm(word)
        allowed = HOMOGRAPHS.get(plain)
        parts.append("_" if allowed is not None and word not in allowed else plain)
    return " ".join(part for part in parts if part)


def _tag_list(tags: dict[str, Any], key: str) -> tuple[str, ...]:
    value = tags.get(key)
    if isinstance(value, list):
        return tuple(_norm(str(item)) for item in value if str(item).strip())
    return ()


def load_catalog(session: Session) -> list[RecipeEntry]:
    signature = session.execute(
        select(func.count(Recipe.id), func.max(Recipe.updated_at)).where(
            Recipe.status == "published"
        )
    ).one()
    key = (int(signature[0] or 0), signature[1])
    return _cache.get(session, key, _build_catalog)


# Kho món ghi bước sơ chế là "so_che" (dữ liệu cũ dùng "prep"); còn lại là bước nấu.
PREP_STEP_TYPES = ("so_che", "prep")


def _build_catalog(session: Session) -> list[RecipeEntry]:
    recipes = session.scalars(
        select(Recipe)
        .where(Recipe.status == "published")
        .options(selectinload(Recipe.ingredients), selectinload(Recipe.steps))
        .order_by(Recipe.catalog_id, Recipe.slug)
    ).all()
    entries: list[RecipeEntry] = []
    for recipe in recipes:
        tags = (recipe.content or {}).get("tags") or {}
        if not isinstance(tags, dict):
            tags = {}  # dữ liệu nhập lỗi (tags dạng danh sách) không được làm hỏng cả chat
        ingredients = tuple(_norm(item.name) for item in recipe.ingredients)
        # Nguyên liệu tên đúng một chữ "Bơ" là bơ (butter/quả bơ), không phải thịt bò.
        fused_ingredients = tuple("bobeo" if item == "bo" else _fuse(item) for item in ingredients)
        main = _tag_list(tags, "main_ingredient")
        spicy = tags.get("spicy_level")
        content = recipe.content or {}
        detail = " ".join(
            str(part)
            for part in (
                recipe.excerpt,
                recipe.serving,
                recipe.tip,
                content.get("description") or "",
                " ".join(map(str, content.get("tips") or []))
                if isinstance(content.get("tips"), list)
                else str(content.get("tips") or ""),
                " ".join(_tag_list(tags, "keywords")),
            )
            if part
        )
        oil = sum(
            traits.oil_amount(
                _norm(item.name),
                float(item.amount) if item.amount is not None else None,
                _norm(item.unit or ""),
            )
            for item in recipe.ingredients
        )
        aliases = tuple(
            str(item).strip()
            for item in (content.get("aliases") or [])
            if isinstance(item, str) and str(item).strip()
        )
        raw_tips = content.get("tips")
        tip_lines = (
            [str(item) for item in raw_tips if str(item).strip()]
            if isinstance(raw_tips, list)
            else (recipe.tip or "").splitlines()
        )
        ordered = sorted(recipe.steps, key=lambda step: step.position)
        entries.append(
            RecipeEntry(
                slug=recipe.slug,
                name=recipe.name,
                excerpt=recipe.excerpt,
                region=recipe.region,
                category=recipe.category,
                difficulty=recipe.difficulty,
                minutes=recipe.prep_minutes + recipe.cook_minutes,
                servings=recipe.base_servings,
                image_path=recipe.image_path,
                name_norm=_norm(recipe.name),
                text_norm=recipe.search_text or _norm(f"{recipe.name} {recipe.excerpt}"),
                ingredient_text=" | ".join(
                    (*fused_ingredients, *(_fuse(item) for item in main), _fuse(_norm(recipe.name)))
                ),
                ingredients=ingredients,
                meal_types=_tag_list(tags, "meal_type"),
                methods=_tag_list(tags, "cooking_method"),
                spicy=int(spicy) if isinstance(spicy, int | float) else 0,
                detail_norm=_norm(detail),
                oil_ml=round(oil / max(1, recipe.base_servings), 1),
                aliases=aliases,
                alias_norms=tuple(_norm(alias) for alias in aliases),
                prep_steps=tuple(s.content for s in ordered if s.step_type in PREP_STEP_TYPES),
                steps=tuple(s.content for s in ordered if s.step_type not in PREP_STEP_TYPES),
                tips=tuple(line.strip() for line in tip_lines if line.strip()),
            )
        )
    return entries


# ---------------------------------------------------------------------------
# Hiểu câu hỏi.
# ---------------------------------------------------------------------------
def _has(text: str, *phrases: str) -> bool:
    return any(re.search(rf"(?:^| ){re.escape(phrase)}(?: |$)", text) for phrase in phrases)


REGION_WORDS = {
    "Bắc": (
        "mien bac",
        "bac bo",
        "ha noi",
        "nguoi bac",
        "kieu bac",
        "tay bac",
        "dong bac",
        "hai phong",
        "nam dinh",
        "bac ninh",
        "north",
        "northern",
    ),
    "Trung": (
        "mien trung",
        "trung bo",
        "hue",
        "da nang",
        "hoi an",
        "quang nam",
        "quang ngai",
        "binh dinh",
        "nghe an",
        "nha trang",
        "tay nguyen",
        "kieu trung",
        "central",
    ),
    "Nam": (
        "mien nam",
        "nam bo",
        "sai gon",
        "tp hcm",
        "kieu nam",
        "mien tay",
        "can tho",
        "ben tre",
        "ca mau",
        "south",
        "southern",
    ),
}


@lru_cache(maxsize=128)
def macro_region(region: str) -> str:
    """Gộp vùng chi tiết trong kho ("Bắc Trung Bộ", "Đông Nam Bộ", "Tây Nguyên"…) về Bắc/Trung/Nam.

    Món "Ba miền"/"Toàn quốc" trả về "Ba miền" (hợp mọi vùng).
    """
    text = _norm(region)
    if not text or text in ("ba mien", "toan quoc", "ca nuoc"):
        return "Ba miền"
    if "trung" in text.split() or "tay nguyen" in text:
        return "Trung"
    if "nam" in text.split() or "cuu long" in text or "mien tay" in text:
        return "Nam"
    if "bac" in text.split():
        return "Bắc"
    return region


CATEGORY_WORDS = {
    "Món canh": ("canh", "mon canh", "soup"),
    "Món chay": ("chay", "an chay", "mon chay", "vegetarian", "vegan"),
    "Món rau": ("mon rau", "rau xanh", "an rau", "vegetable", "veggie"),
    "Món nước": ("mon nuoc", "pho", "bun", "hu tieu", "noodle", "noodles"),
    "Món tráng miệng": ("trang mieng", "che", "do ngot", "dessert", "sweet"),
    "Món ăn kèm": ("an kem", "mon phu", "side dish"),
    "Món ăn sáng": ("mon an sang", "do an sang"),
    "Món mặn": ("mon man", "an com", "dua com", "main dish"),
}
METHOD_WORDS = {
    "xao": ("xao", "stir fry", "stir fried"),
    "kho": ("kho", "braised", "braise"),
    "luoc": ("luoc", "boiled"),
    "hap": ("hap", "steamed"),
    "nuong": ("nuong", "grilled", "roast"),
    "chien": ("chien", "ran", "fried"),
    "nau": ("ham", "stew"),
}
# Ánh xạ cách gọi nguyên liệu sang từ khóa tìm kiếm.
INGREDIENT_WORDS: dict[str, tuple[str, ...]] = {
    "ga": ("ga",),
    "chicken": ("ga",),
    "thit heo": ("thit heo", "heo", "lon", "ba chi", "nac", "suon", "gio"),
    "thit lon": ("thit heo", "heo", "lon", "ba chi", "nac", "suon"),
    "pork": ("thit heo", "heo", "ba chi", "nac", "suon"),
    "heo": ("heo", "ba chi", "nac", "suon"),
    "lon": ("heo", "lon", "ba chi", "nac", "suon"),
    "suon": ("suon",),
    "bo": ("bo",),
    "thit bo": ("bo",),
    "beef": ("bo",),
    "ca": ("ca",),
    "fish": ("ca",),
    "tom": ("tom",),
    "shrimp": ("tom",),
    # Bề bề (tôm tít) đứng trước "tôm" khi so cụm dài để không bị hiểu thành tôm.
    "be be": ("be be", "tom tit"),
    "mantis shrimp": ("be be", "tom tit"),
    "muc": ("muc",),
    "squid": ("muc",),
    "cua": ("cua",),
    "crab": ("cua",),
    "trung": ("trung", "trungga", "trungvit", "trungcut"),
    "trung ga": ("trung", "trungga"),
    "trung vit": ("trungvit",),
    "trung cut": ("trungcut",),
    "egg": ("trung", "trungga", "trungvit", "trungcut"),
    "eggs": ("trung", "trungga", "trungvit", "trungcut"),
    "dau phu": ("dauphu",),
    "dau hu": ("dauphu",),
    "tau hu": ("dauphu",),
    "tofu": ("dauphu",),
    "nam": ("nam",),
    "mushroom": ("nam",),
    "vit": ("vit",),
    "duck": ("vit",),
    "ech": ("ech",),
    "oc": ("oc",),
    "ngheu": ("ngheu", "ngao"),
    "bo cau": ("bocau",),
    "ngao": ("ngheu", "ngao"),
    "hen": ("hen",),
    "ca chua": ("cachua",),
    "tomato": ("cachua",),
    "ca rot": ("carot",),
    "ca tim": ("catim",),
    "khoai tay": ("khoaitay",),
    "khoai": ("khoai",),
    "bi": ("bi",),
    "bi do": ("bi do",),
    "rau muong": ("raumuong",),
    "cai": ("cai",),
    "gao": ("gao",),
    "bun": ("bun",),
    "mi": ("mi",),
}
INGREDIENT_LABELS = {
    "ga": "gà",
    "thit heo": "thịt heo",
    "thit lon": "thịt lợn",
    "heo": "thịt heo",
    "lon": "thịt lợn",
    "suon": "sườn",
    "bo": "bò",
    "thit bo": "thịt bò",
    "ca": "cá",
    "tom": "tôm",
    "be be": "bề bề",
    "muc": "mực",
    "cua": "cua",
    "trung": "trứng",
    "trung ga": "trứng gà",
    "trung vit": "trứng vịt",
    "trung cut": "trứng cút",
    "dau phu": "đậu phụ",
    "dau hu": "đậu hũ",
    "tau hu": "tàu hũ",
    "nam": "nấm",
    "vit": "vịt",
    "ech": "ếch",
    "oc": "ốc",
    "ngheu": "nghêu",
    "ngao": "ngao",
    "hen": "hến",
    "bo cau": "bồ câu",
    "ca chua": "cà chua",
    "ca rot": "cà rốt",
    "ca tim": "cà tím",
    "khoai tay": "khoai tây",
    "khoai": "khoai",
    "bi": "bí",
    "bi do": "bí đỏ",
    "rau muong": "rau muống",
    "cai": "cải",
    "gao": "gạo",
    "bun": "bún",
    "mi": "mì",
}


# Nhóm dị ứng thường gặp không có trong INGREDIENT_WORDS (chỉ dùng để loại món, không dùng
# để hiểu câu hỏi nên không ảnh hưởng parse_intent).
ALLERGEN_WORDS: dict[str, tuple[str, ...]] = {
    "dau phong": ("dau phong", "lac", "dauphong"),
    "sua": ("sua", "sua tuoi", "sua dac", "sua chua", "pho mai", "kem tuoi", "bo lat", "bobeo"),
    "vung": ("vung", "me rang", "dau me", "hat me"),
    "hat dieu": ("hat dieu", "dieu"),
    "bot mi": ("botmi", "bot mi", "mi"),
}
ALLERGEN_LABELS = {
    "dau phong": "đậu phộng",
    "sua": "sữa",
    "vung": "mè/vừng",
    "hat dieu": "hạt điều",
    "bot mi": "bột mì",
}
# Cách gọi -> nhóm dị ứng (đã bỏ dấu).
ALLERGEN_ALIASES: dict[str, str] = {
    "dau phong": "dau phong",
    "lac": "dau phong",
    "peanut": "dau phong",
    "peanuts": "dau phong",
    "sua": "sua",
    "milk": "sua",
    "dairy": "sua",
    "lactose": "sua",
    "vung": "vung",
    "me": "vung",
    "sesame": "vung",
    "hat dieu": "hat dieu",
    "cashew": "hat dieu",
    "gluten": "bot mi",
    "bot mi": "bot mi",
}
SHELLFISH = ("tom", "cua", "ngheu", "ngao", "hen", "oc")


def ingredient_label(word: str, language: Language = "vi") -> str:
    if language == "en":
        return word
    return INGREDIENT_LABELS.get(word) or ALLERGEN_LABELS.get(word, word)


def exclusions_in(text: str) -> list[str]:
    """Nguyên liệu cần loại từ một đoạn tự do như "tôm, đậu phộng, hải sản có vỏ".

    Dùng cho ô "Dị ứng" trong cài đặt: mọi thứ được nhắc đều là thứ phải tránh.
    """
    words: list[str] = []

    def add(*items: str) -> None:
        words.extend(item for item in items if item not in words)

    pieces = (
        part
        for chunk in re.split(r"[,;/\n+.]", text)
        for part in re.split(r" va | and | hoac | or ", f" {_norm(chunk)} ")
    )
    for raw in pieces:
        segment = re.sub(
            r"^(?:(?:bi|khong an|khong|kieng|tranh|di ung voi|di ung|allergic to|"
            r"allergy|an)\s+)+",
            "",
            raw.strip(),
        ).strip()
        if len(segment) < 2:
            continue
        if re.search(r"(?:^| )(?:hai san co vo|giap xac|shellfish|crustacean)(?: |$)", segment):
            add(*SHELLFISH)
            continue
        if re.search(r"(?:^| )(?:hai san|seafood)(?: |$)", segment):
            add(*SEAFOOD)
            continue
        found = False
        for alias in sorted(ALLERGEN_ALIASES, key=len, reverse=True):
            if re.search(rf"(?:^| ){re.escape(alias)}(?: |$)", segment):
                add(ALLERGEN_ALIASES[alias])
                found = True
                break
        if found:
            continue
        fused = f" {_fuse(segment)} "
        for word in sorted(INGREDIENT_WORDS, key=len, reverse=True):
            pattern = rf" {re.escape(_fuse(word))} "
            if re.search(pattern, fused):
                # "tôm cua" -> cả tôm lẫn cua; bỏ cụm đã khớp để "thịt heo" không khớp thêm "heo".
                add(word)
                fused = re.sub(pattern, "  ", fused)
                found = True
        if not found and len(segment.split()) <= 3:
            # Nguyên liệu lạ ("kiwi", "hat oc cho"): vẫn loại món có đúng cụm này.
            add(segment)
    return words


NEGATION = (
    r"(?:khong an|khong co|khong dung|khong thich|ghet|kieng|tranh|bo qua|ngoai tru|"
    r"di ung voi|di ung|"
    r"allergic to|without|except|avoid)"
)
GREETING = ("xin chao", "chao", "chao ban", "hello", "hi", "alo", "hey", "chao rong con")
THANKS = ("cam on", "thank", "thanks", "tks", "cam on nhe", "cam on ban")
HELP = ("ban lam duoc gi", "giup gi", "huong dan", "ban la ai", "what can you do", "help")
SUGGEST = (
    "an gi",
    "nau gi",
    "goi y",
    "de xuat",
    "thuc don",
    "mon nao",
    "mon gi",
    "chua biet",
    "ngau nhien",
    "random",
    "suggest",
    "recommend",
    "what should i",
    "what to eat",
    "what to cook",
    "idea",
    "ideas",
    "mon ngon",
)
RECIPE_ASK = (
    "cach nau",
    "cach lam",
    "lam mon",
    "cong thuc",
    "nau mon",
    "how to cook",
    "recipe for",
)
TOPICS = {
    "planner": ("ke hoach", "len lich", "lich nau", "meal plan", "planner"),
    "lunar": ("lich am", "am lich", "lunar"),
    "shopping": ("di cho", "mua sam", "danh sach mua", "shopping", "grocery"),
    "favorite": ("yeu thich", "luu mon", "favorite", "favourite"),
    "account": ("dang nhap", "dang ky", "tai khoan", "mat khau", "login", "sign up", "password"),
    "contact": (
        "lien he",
        "ho tro",
        "support",
        "support inbox",
        "contact",
        "gop y",
        "dia chi",
        "o dau",
        "ha noi",
        "so dien thoai",
        "dien thoai",
        "sdt",
        "phone",
        "email",
        "gmail",
        "hotline",
    ),
    "about": (
        "nha sang lap",
        "nguoi sang lap",
        "ai sang lap",
        "do ai sang lap",
        "tac gia",
        "hoang van long",
        "pham thu quyen",
        "co quyen",
        "dau bep bep viet",
        "ai phu trach san pham",
        "dau bep cua bep viet",
        "bep viet chef",
        "founder",
        "product lead",
        "who founded",
        "who created",
    ),
    "submit": ("de xuat mon", "gui mon", "dong gop mon", "submit recipe"),
}


RECIPE_FILLER = (
    "cach nau",
    "cach lam",
    "lam mon",
    "nau mon",
    "cong thuc",
    "huong dan",
    "nguyen lieu",
    "how to cook",
    "recipe for",
    "mon",
    "nau",
    "lam",
    "cua",
    "the nao",
    "nhu the nao",
    "ra sao",
    "voi",
    "giup minh",
    "giup toi",
    "di",
    "nhe",
    "a",
    "the",
    "recipe",
    "how",
    "to",
    "cook",
    "make",
)


def _match_recipe(text: str, catalog: list[RecipeEntry]) -> list[RecipeEntry]:
    """Món có tên nằm trọn trong câu, hoặc tên món bắt đầu bằng cụm người dùng gõ."""
    exact: list[tuple[int, RecipeEntry]] = []
    padded = f" {text} "
    for entry in catalog:
        # Tên chính hoặc tên gọi khác ("thịt kho tàu" → Thịt kho trứng), cụm từ hai chữ trở lên.
        names = (entry.name_norm, *(alias for alias in entry.alias_norms if " " in alias))
        longest = max((len(name) for name in names if name and f" {name} " in padded), default=0)
        if longest:
            exact.append((longest, entry))
    if exact:
        return [max(exact, key=lambda item: item[0])[1]]
    core = text
    for filler in sorted(RECIPE_FILLER, key=len, reverse=True):
        core = re.sub(rf"(?:^| ){re.escape(filler)}(?= |$)", " ", core)
    core = " ".join(core.split())
    if len(core.split()) < 2:
        return []
    prefix = [
        entry
        for entry in catalog
        if entry.name_norm.startswith(core + " ") or entry.name_norm == core
    ]
    return sorted(prefix, key=lambda entry: len(entry.name_norm))[:3]


def parse_intent(message: str, catalog: list[RecipeEntry]) -> Intent:
    text = _norm(message)
    intent = Intent()
    if not text:
        return intent
    # Bản đã che từ trùng chữ ("của" không phải cua, "bị" không phải bí) để nhận món/nguyên liệu.
    masked = masked_norm(message)

    meal_words = {
        "sang": ("bua sang", "an sang", "buoi sang", "sang nay", "breakfast"),
        "trua": ("bua trua", "an trua", "trua nay", "buoi trua", "lunch"),
        "toi": ("bua toi", "an toi", "toi nay", "buoi toi", "dinner", "tonight", "supper"),
        "an nhe": ("an nhe", "an vat", "snack", "light"),
    }
    for meal, words in meal_words.items():
        if _has(masked, *words):
            intent.meal = meal
            break
    for region, words in REGION_WORDS.items():
        if _has(text, *words):
            intent.regions.add(region)
    for category, words in CATEGORY_WORDS.items():
        if _has(masked, *words):
            intent.categories.add(category)
    if intent.meal == "sang":
        intent.categories.discard("Món mặn")
    for method, words in METHOD_WORDS.items():
        if _has(masked, *words):
            intent.methods.add(method)

    minutes = re.search(
        r"(?:duoi|it hon|khong qua|toi da|under|less than|within)?\s*"
        r"(\d{1,3})\s*(?:phut|p|min|mins|minutes)\b",
        text,
    )
    if minutes:
        intent.max_minutes = max(5, min(240, int(minutes.group(1))))
    elif _has(
        text, "nhanh", "nhanh gon", "gap", "it thoi gian", "quick", "fast", "ban ron", "busy"
    ):
        intent.max_minutes = 30
    if _has(text, "de lam", "de nau", "mon de", "don gian", "easy", "simple", "nguoi moi"):
        intent.easy = True
    people = re.search(r"(\d{1,2})\s*(?:nguoi|suat|phan|people|persons|servings)\b", text)
    if people:
        intent.servings = max(1, min(30, int(people.group(1))))
    if _has(
        text,
        "khong cay",
        "it cay",
        "not spicy",
        "mild",
        "tre em",
        "em be",
        "tre nho",
        "con nho",
        "cho be",
        "be an",
        "kids",
        "children",
    ):
        intent.not_spicy = True
    if _has(
        text, "mam com", "ca mam", "bua com gia dinh", "com gia dinh", "family meal", "full meal"
    ):
        intent.full_meal = True

    excluded_spans: list[tuple[int, int]] = []
    for match in re.finditer(rf"{NEGATION} ((?:\w+ ?){{1,3}})", masked):
        segment = match.group(1)
        if re.search(r"(?:^| )(?:hai san|seafood)(?: |$)", segment):
            # "Kiêng hải sản" = bỏ cả nhóm tôm, mực, cua, nghêu, ốc… như trong ghi nhớ.
            intent.exclude.extend(word for word in SEAFOOD if word not in intent.exclude)
            excluded_spans.append(match.span())
            continue
        fused_segment = _fuse(segment)
        for word in sorted(INGREDIENT_WORDS, key=len, reverse=True):
            target = _fuse(word)
            if re.search(rf"(?:^| ){re.escape(target)}(?: |$)", fused_segment):
                intent.exclude.append(word)
                excluded_spans.append(match.span())
                break
    remaining = masked
    for start, end in reversed(excluded_spans):
        remaining = remaining[:start] + " " + remaining[end:]
    for words in (*REGION_WORDS.values(), *meal_words.values()):
        for phrase in words:
            remaining = re.sub(rf"(?:^| ){re.escape(phrase)}(?= |$)", " ", remaining)
    remaining = _fuse(remaining)
    for word in sorted(INGREDIENT_WORDS, key=len, reverse=True):
        target = _fuse(word)
        if re.search(rf"(?:^| ){re.escape(target)}(?: |$)", remaining):
            # Cụm dài khớp trước rồi bị bỏ khỏi chuỗi, nên "cà chua" không bị hiểu thành "cá".
            intent.include.append(word)
            remaining = re.sub(rf"(?:^| ){re.escape(target)}(?= |$)", " ", remaining)
    # "bún", "mì" là món nước chứ không phải nguyên liệu khi người dùng hỏi kiểu "ăn bún".
    if "Món nước" in intent.categories:
        intent.include = [word for word in intent.include if word not in ("bun", "mi")]

    for topic, words in TOPICS.items():
        if _has(text, *words):
            intent.topic = topic
            break

    matches = _match_recipe(masked, catalog)
    recipe = matches[0] if len(matches) == 1 else None
    if len(matches) > 1:
        intent.candidates = matches
    asks_recipe = _has(text, *RECIPE_ASK) or _has(text, "nguyen lieu", "ingredients", "bao lau")
    intent.traits = traits.detect(text)
    filters = bool(
        intent.traits
        or intent.meal
        or intent.regions
        or intent.categories
        or intent.max_minutes
        or intent.include
        or intent.methods
        or intent.full_meal
        # "Món không cay", "nấu cho 4 người", "kiêng hải sản" cũng là yêu cầu gợi ý món.
        or intent.not_spicy
        or intent.servings
        or intent.exclude
    )
    if recipe and (asks_recipe or len(text.split()) <= len(recipe.name_norm.split()) + 3):
        intent.kind = "recipe"
        intent.recipe = recipe
    elif intent.candidates and not _has(text, *SUGGEST):
        intent.kind = "pick"
    elif _has(text, *SUGGEST) or intent.full_meal or (filters and not intent.topic):
        intent.kind = "suggest"
    elif intent.topic:
        intent.kind = "topic"
    elif _has(text, *THANKS):
        intent.kind = "thanks"
    elif _has(text, *HELP):
        intent.kind = "help"
    elif _has(text, *GREETING) and len(text.split()) <= 5:
        intent.kind = "greeting"
    elif filters:
        intent.kind = "suggest"
    if recipe is not None and intent.kind == "recipe":
        intent.alias = _alias_used(recipe, masked)
    return _route(message, text, masked, intent, catalog)


def _alias_used(recipe: RecipeEntry, masked: str) -> str:
    """Tên gọi khác người dùng đã dùng ("thịt kho tàu") khi tên chính không có trong câu."""
    if _has(masked, recipe.name_norm):
        return ""
    return next(
        (
            alias
            for alias, plain in zip(recipe.aliases, recipe.alias_norms, strict=False)
            if _has(masked, plain)
        ),
        "",
    )


# ---------------------------------------------------------------------------
# Thứ tự ưu tiên ý định: ngoài phạm vi → mẹo/xử lý sự cố → cách nấu một món → món ngoài kho
# → thực đơn nhiều ngày → chế độ ăn theo sức khỏe → gợi ý theo nguyên liệu/chung.
# ---------------------------------------------------------------------------
# Câu hỏi kiến thức chung: không có từ nào về bếp thì là ngoài phạm vi.
GENERAL_KNOWLEDGE = (
    "thu do",
    "tong thong",
    "thu tuong",
    "chu tich nuoc",
    "dan so",
    "dien tich",
    "bao nhieu km",
    "lap trinh",
    "python",
    "javascript",
    "viet code",
    "chung khoan",
    "co phieu",
    "bitcoin",
    "tien ao",
    "bong da",
    "world cup",
    "ca si",
    "dien vien",
    "bo phim",
    "xem phim",
    "giai toan",
    "phuong trinh",
    "chien tranh",
    "chinh tri",
    "bau cu",
    "ty gia",
    "gia vang",
    "thoi su",
    "hanh tinh",
    "vu tru",
    "quoc gia nao",
    "nuoc nao",
    "capital of",
    "president",
    "football",
    "programming",
    "stock market",
)
# Từ cho biết câu hỏi có dính tới ăn uống/nấu nướng (so trên bản đã che từ trùng chữ).
FOOD_CUES = (
    "mon",
    "an",
    "nau",
    "bep",
    "com",
    "canh",
    "rau",
    "thit",
    "banh",
    "bun",
    "pho",
    "chao",
    "xoi",
    "che",
    "lau",
    "nuong",
    "chien",
    "xao",
    "luoc",
    "hap",
    "kho",
    "ham",
    "ran",
    "ninh",
    "goi",
    "gia vi",
    "nuoc mam",
    "nuoc dung",
    "nuoc cham",
    "thuc don",
    "bua",
    "do an",
    "thuc an",
    "thuc pham",
    "dinh duong",
    "calo",
    "cong thuc",
    "nguyen lieu",
    "ngon",
    "tu lanh",
    "di cho",
    "trai cay",
    "hoa qua",
    "uong",
    "food",
    "cook",
    "recipe",
    "dish",
    "eat",
    "meal",
)
DIETS: dict[str, tuple[str, ...]] = {
    "diabetes": ("tieu duong", "dai thao duong", "duong huyet", "diabetes", "diabetic"),
    "weight": ("giam can", "an kieng", "it calo", "giam mo", "eat clean", "lose weight"),
    "pressure": ("huyet ap", "cao huyet ap", "an nhat", "it muoi", "blood pressure"),
    "gout": ("gout", "benh gut", "axit uric", "acid uric"),
}
PLAN_WORDS = ("thuc don", "len thuc don", "ke hoach an", "lich an", "meal plan", "menu")
_DURATION = re.compile(r"(?:^| )(\d{1,2}|mot|hai|ba|bon|nam|sau|bay) (tuan|ngay)(?= |$)")
_NUMBER_WORDS = {"mot": 1, "hai": 2, "ba": 3, "bon": 4, "nam": 5, "sau": 6, "bay": 7}
_BUDGET = re.compile(r"(\d+(?:[.,]\d+)?)\s*(k|nghin|ngan|tr|trieu|d|dong|vnd)(?= |$)")


def _food_related(masked: str, intent: Intent) -> bool:
    return bool(
        _has(masked, *FOOD_CUES)
        or intent.include
        or intent.exclude
        or intent.recipe
        or intent.candidates
        or intent.categories
        or intent.methods
        or intent.traits
    )


def _plan_days(text: str) -> int | None:
    if not _has(text, *PLAN_WORDS):
        return None
    if _has(text, "ca tuan", "tuan nay", "tuan toi", "tuan sau", "hang tuan", "week", "weekly"):
        return 7
    match = _DURATION.search(text)
    if not match:
        return None
    raw, unit = match.groups()
    count = int(raw) if raw.isdigit() else _NUMBER_WORDS[raw]
    return max(1, min(7, count * 7 if unit == "tuan" else count))


def _budget(text: str) -> int | None:
    match = _BUDGET.search(text)
    if not match:
        return None
    value = float(match.group(1).replace(",", "."))
    unit = match.group(2)
    scale = 1_000 if unit in ("k", "nghin", "ngan") else 1_000_000 if unit in ("tr", "trieu") else 1
    amount = int(value * scale)
    return amount if amount >= 10_000 else None


# Từ chung chung trong tên món: trùng một từ này chưa đủ để coi là "món gần giống".
_GENERIC_NAME_WORDS_TEXT = (
    "banh mon canh com bun pho mi mien che xoi thit ca ga bo heo lon rau kho xao "
    "chien nuong luoc hap sot cuon tron nau lau chao goi nem cha ran rang ham nuoc "
    "kieu bac trung nam va voi chay"
)
GENERIC_NAME_WORDS = frozenset(_GENERIC_NAME_WORDS_TEXT.split())
_HOWTO_LEAD = re.compile(
    r"^(?:(?:cho|giúp|chỉ|bày)\s+(?:mình|tôi|em|tớ|tui)\s+)?(?:xin\s+)?"
    r"(?:(?:cách|công thức|hướng dẫn|bí quyết)(?:\s+(?:làm|nấu|chế biến))?|"
    r"làm sao(?:\s+để)?\s+(?:nấu|làm)|how to (?:cook|make)|recipe for)\s+(?:món\s+)?",
    re.IGNORECASE,
)
_HOWTO_TAIL = re.compile(
    r"(?:\s+(?:như thế nào|thế nào|ra sao|sao|với|nhé|nha|đi|ạ|vậy|được không))*\s*[?.!…]*$",
    re.IGNORECASE,
)


def _dish_phrase(message: str, core: str) -> str:
    """Tên món người dùng hỏi, giữ cách viết có dấu nếu được ("bánh croissant")."""
    first = message.strip().splitlines()[0] if message.strip() else ""
    phrase = _HOWTO_TAIL.sub("", _HOWTO_LEAD.sub("", first.strip())).strip(" ,.;:")
    if not phrase or len(phrase) > 60:
        phrase = core
    return phrase[:1].upper() + phrase[1:]


def _recipe_core(text: str) -> str:
    core = text
    for filler in sorted(RECIPE_FILLER, key=len, reverse=True):
        core = re.sub(rf"(?:^| ){re.escape(filler)}(?= |$)", " ", core)
    return " ".join(word for word in core.split() if word != "_")


def _related(words: list[str], catalog: list[RecipeEntry]) -> list[RecipeEntry]:
    """Món thật sự gần tên người dùng hỏi: trùng ít nhất hai từ, trong đó có một từ riêng."""
    wanted = set(words)
    scored: list[tuple[int, RecipeEntry]] = []
    for entry in catalog:
        shared = wanted & set(entry.name_norm.split())
        if len(shared) >= 2 and shared - GENERIC_NAME_WORDS:
            scored.append((len(shared), entry))
    scored.sort(key=lambda item: (-item[0], len(item[1].name_norm)))
    return [entry for _, entry in scored[:3]]


def _route(
    message: str, text: str, masked: str, intent: Intent, catalog: list[RecipeEntry]
) -> Intent:
    dish_ask = _has(text, *DISH_ASK)
    if intent.kind in ("greeting", "thanks", "help"):
        return intent
    if _has(text, *GENERAL_KNOWLEDGE) and not _food_related(masked, intent):
        intent.kind = "off_topic"
        return intent
    found = tips.find(message)
    if found and not dish_ask:
        intent.tip = found[0]
        # "Cách làm thịt kho tàu không bị khô": vẫn trả công thức, kèm đúng mẹo người dùng cần.
        intent.kind = "recipe" if intent.kind == "recipe" else "tip"
        return intent
    days = _plan_days(text)
    if days:
        intent.kind = "plan"
        intent.plan_days = days
        intent.budget = _budget(text)
        intent.thrifty = _has(
            text, "tiet kiem", "re", "binh dan", "sinh vien", "it tien", "cheap", "budget"
        )
        intent.meal = None
        return intent
    if intent.kind in ("recipe", "pick", "topic"):
        return intent
    if asks_how_to(message) and not dish_ask:
        words = _recipe_core(masked).split()
        if words:
            contains = [
                entry
                for entry in catalog
                if all(word in entry.name_norm.split() for word in words)
                or any(all(word in alias.split() for word in words) for alias in entry.alias_norms)
            ]
            if 0 < len(contains) <= 3:
                intent.kind = "pick" if len(contains) > 1 else "recipe"
                intent.candidates = contains if len(contains) > 1 else []
                intent.recipe = contains[0] if len(contains) == 1 else None
                return intent
            if not contains:
                intent.kind = "unknown_dish"
                intent.dish = _dish_phrase(message, " ".join(words))
                intent.candidates = _related(words, catalog)
                return intent
    for diet, phrases in DIETS.items():
        if _has(text, *phrases):
            intent.diet = diet
            intent.kind = "suggest"
            intent.meal = None if intent.meal == "an nhe" else intent.meal
            return intent
    if intent.kind == "fallback" and not _food_related(masked, intent):
        intent.kind = "off_topic"
    return intent


# ---------------------------------------------------------------------------
# Chọn món.
# ---------------------------------------------------------------------------
def _contains(entry: RecipeEntry, word: str) -> bool:
    keywords = _keywords(word)
    return any(
        re.search(rf"(?:^| |\|){re.escape(keyword)}(?: |$|\|)", entry.ingredient_text)
        for keyword in keywords
    )


def _filtered(intent: Intent, catalog: list[RecipeEntry], *, strict: bool) -> list[RecipeEntry]:
    pool: list[RecipeEntry] = []
    for entry in catalog:
        if any(_contains(entry, word) for word in intent.exclude):
            continue
        # Chế độ ăn theo sức khỏe là điều kiện cứng: kể cả khi nới lỏng cũng không gợi ý món hại.
        if intent.diet and not diet_ok(entry, intent.diet):
            continue
        if intent.not_spicy and entry.spicy >= 2:
            continue
        if "Món chay" in intent.categories and entry.category != "Món chay":
            continue
        if strict:
            region = macro_region(entry.region)
            if intent.regions and region not in intent.regions and region != "Ba miền":
                continue
            other = intent.categories - {"Món chay"}
            if other and entry.category not in other:
                continue
            if intent.max_minutes and entry.minutes > intent.max_minutes:
                continue
            if intent.easy and entry.difficulty not in ("Dễ", "Vừa"):
                continue
            if intent.methods and not any(
                method in entry.methods or method in entry.name_norm.split()
                for method in intent.methods
            ):
                continue
            if intent.include and not all(_contains(entry, word) for word in intent.include):
                continue
        pool.append(entry)
    return pool


# ---------------------------------------------------------------------------
# Ghi nhớ của người dùng (khẩu vị, dị ứng, số người) áp vào mọi lần gợi ý.
# ---------------------------------------------------------------------------
@dataclass(slots=True)
class Preferences:
    exclude: list[str] = field(default_factory=list)
    not_spicy: bool = False
    servings: int | None = None
    vegetarian: bool = False
    # Ưu tiên mềm từ cài đặt tài khoản: vùng miền hay ăn, nhà có trẻ nhỏ/người lớn tuổi
    # (xếp món ít cay lên trước), giới hạn thời gian nấu mặc định.
    regions: list[str] = field(default_factory=list)
    gentle: bool = False
    max_minutes: int | None = None


SEAFOOD = ("tom", "muc", "cua", "ngheu", "ngao", "hen", "oc")


def preferences_from(notes: list[str]) -> Preferences:
    prefs = Preferences()
    for note in notes:
        text = _norm(note)
        for match in re.finditer(rf"{NEGATION} ((?:\w+ ?){{1,4}})", text):
            segment = match.group(1)
            if re.search(r"(?:^| )(?:hai san|seafood)(?: |$)", segment):
                prefs.exclude.extend(word for word in SEAFOOD if word not in prefs.exclude)
                continue
            fused_segment = _fuse(segment)
            for word in sorted(INGREDIENT_WORDS, key=len, reverse=True):
                if re.search(rf"(?:^| ){re.escape(_fuse(word))}(?: |$)", fused_segment):
                    if word not in prefs.exclude:
                        prefs.exclude.append(word)
                    break
        if re.search(r"(?:khong|it|kieng|so|tranh) (?:an )?cay|not spicy|no spicy|mild", text):
            prefs.not_spicy = True
        if _has(text, "tre em", "em be", "tre nho", "kids"):
            prefs.not_spicy = True
        people = re.search(r"(\d{1,2})\s*(?:nguoi|thanh vien|people|persons)\b", text)
        if people:
            prefs.servings = max(1, min(30, int(people.group(1))))
        if re.search(r"(?:^| )(?:an chay|vegetarian|vegan)(?: |$)", text) and not _has(
            text, "khong an chay", "ngay ram", "mung mot", "thi thoang", "thinh thoang"
        ):
            prefs.vegetarian = True
    return prefs


def apply_preferences(intent: Intent, prefs: Preferences | None) -> Intent:
    if prefs is None:
        return intent
    intent.exclude.extend(word for word in prefs.exclude if word not in intent.exclude)
    intent.not_spicy = intent.not_spicy or prefs.not_spicy
    intent.servings = intent.servings or prefs.servings
    intent.max_minutes = intent.max_minutes or prefs.max_minutes
    intent.gentle = intent.gentle or prefs.gentle
    intent.prefer_regions.update(prefs.regions)
    if prefs.vegetarian:
        intent.categories.add("Món chay")
    return intent


def allowed(entry: RecipeEntry, prefs: Preferences | None) -> bool:
    """Món không vi phạm ghi nhớ (dị ứng, kiêng, ăn chay, không cay)."""
    if prefs is None:
        return True
    if any(_contains(entry, word) for word in prefs.exclude):
        return False
    if prefs.not_spicy and entry.spicy >= 2:
        return False
    return not (prefs.vegetarian and entry.category != "Món chay")


def _keywords(word: str) -> tuple[str, ...]:
    return INGREDIENT_WORDS.get(word) or ALLERGEN_WORDS.get(word) or (word,)


def restrictions_mentioned(
    message: str, prefs: Preferences | None, entries: list[RecipeEntry] | None = None
) -> list[str]:
    """Thứ cần kiêng (dị ứng/không ăn) mà lượt này thật sự nhắc tới: tin nhắn nêu đúng nguyên
    liệu đó, hoặc món người dùng đang hỏi có chứa nó. Chỉ khi đó mới nhắc lại ràng buộc."""
    if prefs is None or not prefs.exclude:
        return []
    text = _norm(message)
    found: list[str] = []
    for word in prefs.exclude:
        if _has(text, *_keywords(word)) or any(_contains(e, word) for e in entries or []):
            found.append(word)
    return found


# Lời nhờ gợi ý/tìm món: chỉ khi đó câu trả lời mới kèm danh sách/thẻ món.
DISH_ASK = (
    *SUGGEST,
    "tim mon",
    "kiem mon",
    "tim giup",
    "nen an",
    "nen nau",
    "an mon",
    "lam mon gi",
    "mam com",
    "find",
    "search",
    "what can i cook",
    "what can i make",
)


def asks_for_dishes(message: str) -> bool:
    return _has(_norm(message), *DISH_ASK)


def asks_quantity(message: str) -> bool:
    """Hỏi số liệu cụ thể ("bao lâu", "mấy phút", "bao nhiêu gam")."""
    return _has(_norm(message), "bao lau", "may phut", "may gio", "bao nhieu", "how long")


def asks_how_to(message: str) -> bool:
    """Hỏi cách nấu/công thức của một món ("cách làm bề bề rang muối")."""
    return _has(_norm(message), *RECIPE_ASK, "how to cook", "how to make", "recipe for")


# ---------------------------------------------------------------------------
# Chế độ ăn theo sức khỏe: luật lọc thận trọng (không phải lời khuyên y khoa).
# ---------------------------------------------------------------------------
# Món ngọt/tráng miệng/đồ uống ngọt nhận theo chữ đầu tên món hoặc cụm trong tên.
_SWEET_HEADS_TEXT = "che kem mut thach sinh nuoc tra sua yaourt flan"
_SWEET_HEADS = frozenset(_SWEET_HEADS_TEXT.split())
_SWEET_PHRASES = (
    "rau cau",
    "sua chua",
    "sinh to",
    "nuoc ep",
    "tra sua",
    "chua ngot",
    "mat ong",
    "ngao du",
    "duong phen",
    "dam sua",
    "banh ngot",
    "banh flan",
    "caramel",
)
# Món chủ yếu là tinh bột trắng (xôi, bánh, cơm rang, bún, phở…).
_STARCH_HEADS_TEXT = "xoi banh com bun pho mi mien hu chao nui"
_STARCH_HEADS = frozenset(_STARCH_HEADS_TEXT.split())
_FRIED = ("chien", "ran", "chien gion", "tam bot")
_SALTY = (
    "kho",
    "mam",
    "muoi",
    "dua chua",
    "ca man",
    "lap xuong",
    "rang muoi",
    "kho quet",
    "mam ruoc",
)
_GOUT_AVOID = ("long", "gan", "tim", "cat", "bo", "de", *SHELLFISH, "muc", "ca com")
_LEAN = ("ca", "ga", "dauphu", "tom", "trung", "nac")
DIET_LABEL: dict[str, str] = {
    "diabetes": "người tiểu đường",
    "weight": "người đang giảm cân",
    "pressure": "người cần ăn nhạt (huyết áp cao)",
    "gout": "người bị gout",
}
DIET_NOTE: dict[str, str] = {
    "diabetes": (
        "Mình đã bỏ chè, món ngọt và món nhiều tinh bột; nên ăn cơm vừa phải, thêm nhiều rau. "
        "Đây là gợi ý ăn uống chung, không thay cho tư vấn của bác sĩ hay chuyên gia dinh dưỡng."
    ),
    "weight": (
        "Ưu tiên luộc, hấp, canh và nhiều rau, ít dầu mỡ. Lượng ăn phù hợp với bạn thì nên hỏi "
        "chuyên gia dinh dưỡng."
    ),
    "pressure": (
        "Mình tránh món kho mặn, mắm, đồ muối chua; khi nấu nhớ nêm nhạt tay. Chế độ ăn cụ thể "
        "nên theo hướng dẫn của bác sĩ."
    ),
    "gout": (
        "Mình tránh hải sản, nội tạng và thịt đỏ. Mức kiêng cụ thể còn tùy tình trạng, bạn nên "
        "hỏi thêm bác sĩ."
    ),
}


def _name_has(entry: RecipeEntry, *phrases: str) -> bool:
    padded = f" {entry.name_norm} "
    return any(f" {phrase} " in padded for phrase in phrases)


def diet_ok(entry: RecipeEntry, diet: str) -> bool:
    """Món không đi ngược chế độ ăn (luật đơn giản, thận trọng)."""
    head = entry.name_norm.split()[0] if entry.name_norm else ""
    sweet = (
        entry.category == "Món tráng miệng"
        or head in _SWEET_HEADS
        or _name_has(entry, *_SWEET_PHRASES)
        or any(meal in ("trang mieng", "bua phu") for meal in entry.meal_types)
    )
    if diet == "diabetes":
        return not (sweet or head in _STARCH_HEADS)
    if diet == "weight":
        fried = any(method in ("chien", "ran") for method in entry.methods)
        return not (sweet or fried or _name_has(entry, *_FRIED) or head in ("xoi", "banh"))
    if diet == "pressure":
        return not (_name_has(entry, *_SALTY) or "kho" in entry.methods)
    if diet == "gout":
        return not any(_contains(entry, word) for word in _GOUT_AVOID)
    return True


def _diet_rank(entry: RecipeEntry) -> int:
    """Điểm ưu tiên: rau, canh, luộc/hấp và đạm nạc lên trước; món chiên xuống sau."""
    score = 0
    if entry.category in ("Món rau", "Món canh") or {"luoc", "hap"} & set(entry.methods):
        score += 2
    if any(_contains(entry, word) for word in _LEAN):
        score += 1
    if _name_has(entry, *_FRIED) or "chien" in entry.methods:
        score -= 2
    if everyday(entry):
        score += 1
    return score


def everyday(entry: RecipeEntry) -> bool:
    """Món cơm nhà quen thuộc: tên không gắn địa danh/đặc sản (không có chữ viết hoa sau chữ
    đầu, như "Lạng Sơn", "Tây Bắc"), không quá cầu kỳ."""
    proper = any(word[:1].isupper() for word in entry.name.split()[1:])
    return not proper and entry.difficulty != "Khó" and len(entry.ingredients) <= 14


def _include_hits(entry: RecipeEntry, include: list[str]) -> int:
    """Số nguyên liệu người dùng có xuất hiện ngay trong tên món (món chính làm từ chúng)."""
    name = f" {_fuse(entry.name_norm)} "
    return sum(
        any(f" {_fuse(keyword)} " in name for keyword in _keywords(word)) for word in include
    )


def _meal_ok(entry: RecipeEntry, meal: str | None) -> bool:
    if meal is None:
        return True
    if meal == "sang":
        return entry.category == "Món ăn sáng" or "sang" in entry.meal_types
    if meal == "an nhe":
        return "an nhe" in entry.meal_types or entry.category == "Món tráng miệng"
    return meal in entry.meal_types or not entry.meal_types


def pick_recipes(
    intent: Intent,
    catalog: list[RecipeEntry],
    *,
    avoid: set[str] | None = None,
    limit: int = 3,
    rng: random.Random | None = None,
) -> tuple[list[RecipeEntry], bool]:
    """Trả về (danh sách món, có khớp đầy đủ điều kiện hay đã nới lỏng)."""
    rng = rng or random.Random()
    avoid = avoid or set()
    strict = _filtered(intent, catalog, strict=True)
    exact = True
    pool = [entry for entry in strict if _meal_ok(entry, intent.meal)] or strict
    if intent.meal in ("trua", "toi") and not intent.categories:
        mains = [entry for entry in pool if entry.category not in ("Món ăn kèm", "Món tráng miệng")]
        pool = mains or pool
    if not pool and intent.include:
        # Nới lỏng: chỉ cần chứa một trong các nguyên liệu người dùng có.
        loose = _filtered(replace(intent, include=[]), catalog, strict=True)
        pool = [entry for entry in loose if any(_contains(entry, w) for w in intent.include)]
        exact = False
    if not pool:
        pool = [
            entry
            for entry in _filtered(intent, catalog, strict=False)
            if _meal_ok(entry, intent.meal)
        ]
        exact = False
    fresh = [entry for entry in pool if entry.slug not in avoid] or pool
    rng.shuffle(fresh)
    # Ưu tiên món ít thời gian hơn khi người dùng muốn nhanh, món dễ khi muốn đơn giản.
    if intent.max_minutes or intent.easy:
        fresh.sort(key=lambda entry: (entry.minutes, entry.difficulty != "Dễ"))
        fresh = fresh[: max(limit * 3, limit)]
        rng.shuffle(fresh)
    if intent.include:
        # "Có trứng, cà chua": món làm chủ yếu từ chính các nguyên liệu đó (tên món có chúng,
        # ít nguyên liệu khác) lên trước món chỉ dùng chúng làm phụ như bánh căn, lẩu.
        fresh.sort(
            key=lambda entry: (-_include_hits(entry, intent.include), len(entry.ingredients) > 12)
        )
    if intent.diet:
        fresh.sort(key=lambda entry: -_diet_rank(entry))
    elif intent.meal in ("trua", "toi") and not (intent.regions or intent.traits):
        # Bữa cơm nhà hằng ngày: món quen thuộc lên trước đặc sản vùng (vẫn ngẫu nhiên trong nhóm).
        fresh.sort(key=lambda entry: not everyday(entry))
    if intent.gentle:
        # Nhà có trẻ nhỏ/người lớn tuổi: món không cay lên trước (không loại hẳn món cay vừa).
        fresh.sort(key=lambda entry: entry.spicy >= 1)
    if intent.regions:
        # Hỏi "món miền Trung" thì món đặc trưng của vùng đứng trước món "Ba miền".
        fresh.sort(key=lambda entry: macro_region(entry.region) not in intent.regions)
    elif intent.prefer_regions:
        # Vùng miền trong cài đặt chỉ cộng điểm nhẹ: đưa một món của vùng đó lên đầu.
        local = next(
            (e for e in fresh[: limit * 3] if macro_region(e.region) in intent.prefer_regions),
            None,
        )
        if local is not None:
            fresh.remove(local)
            fresh.insert(0, local)
    if intent.traits:
        # Món khớp nhiều yêu cầu vị/cách nấu nhất lên đầu; cùng điểm thì giữ thứ tự ngẫu nhiên.
        scores = {entry.slug: traits.total(entry, intent.traits) for entry in fresh}
        ranked = sorted(fresh, key=lambda entry: scores[entry.slug], reverse=True)
        best = ranked[: max(limit * 2, limit)]
        top_matched, top_points = scores[best[0].slug] if best else (0, 0.0)
        # Chỉ xáo trộn các món sát điểm món đầu để mỗi lần hỏi có món khác mà vẫn đúng ý.
        same = [
            entry
            for entry in best
            if scores[entry.slug][0] == top_matched and scores[entry.slug][1] >= top_points - 1
        ]
        rng.shuffle(same)
        fresh = same + [entry for entry in best if entry not in same]
        exact = exact and top_matched == len(intent.traits)
    picks = fresh[:limit]
    if intent.meal in ("trua", "toi") and not intent.categories and limit > 1:
        # Hỏi bữa trưa/tối chung chung: luôn có ít nhất một món mặn ăn với cơm.
        mains = [entry for entry in fresh if entry.category == "Món mặn"]
        main = next((entry for entry in mains if everyday(entry)), None) or next(iter(mains), None)
        if main is not None and all(entry.category != "Món mặn" for entry in picks):
            picks = [main, *picks[: limit - 1]]
    return picks, exact


def compose_meal(
    intent: Intent, catalog: list[RecipeEntry], *, avoid: set[str], rng: random.Random
) -> list[RecipeEntry]:
    picks: list[RecipeEntry] = []
    vegetarian = "Món chay" in intent.categories
    plan = (
        [("Món chay",), ("Món chay",), ("Món chay",)]
        if vegetarian
        else [("Món mặn",), ("Món canh",), ("Món rau", "Món ăn kèm")]
    )
    for categories in plan:
        if vegetarian:
            wanted = {"Món chay"} if categories == ("Món chay",) else set(categories)
        else:
            wanted = set(categories)
        sub = replace(intent, categories=wanted, full_meal=False)
        chosen, _ = pick_recipes(
            sub, catalog, avoid=avoid | {entry.slug for entry in picks}, limit=1, rng=rng
        )
        if chosen and chosen[0].slug not in {entry.slug for entry in picks}:
            picks.append(chosen[0])
    return picks


# ---------------------------------------------------------------------------
# Lời thoại.
# ---------------------------------------------------------------------------
MEAL_LABEL: dict[str, dict[Language, str]] = {
    "sang": {"vi": "bữa sáng", "en": "breakfast"},
    "trua": {"vi": "bữa trưa", "en": "lunch"},
    "toi": {"vi": "bữa tối", "en": "dinner"},
    "an nhe": {"vi": "bữa phụ", "en": "a light bite"},
}


DayPart = Literal["sang", "trua", "chieu", "toi", "khuya"]

# Buổi trong ngày theo giờ Việt Nam: (phút bắt đầu tính từ 0h, buổi). Người Việt ăn trưa
# khoảng 11h-12h30 nên "trưa" bắt đầu từ 10h30; khuya kéo từ 21h tới 4h59.
DAY_PARTS: tuple[tuple[int, DayPart], ...] = (
    (5 * 60, "sang"),
    (10 * 60 + 30, "trua"),
    (14 * 60, "chieu"),
    (17 * 60, "toi"),
    (21 * 60, "khuya"),
)
_PART_LABEL: dict[DayPart, dict[Language, str]] = {
    "sang": {"vi": "buổi sáng", "en": "morning"},
    "trua": {"vi": "buổi trưa", "en": "lunchtime"},
    "chieu": {"vi": "buổi chiều", "en": "afternoon"},
    "toi": {"vi": "buổi tối", "en": "evening"},
    "khuya": {"vi": "đêm khuya", "en": "late night"},
}
# Bữa nên gợi ý khi người dùng hỏi "ăn gì" mà không nói rõ bữa nào.
_PART_HINT: dict[DayPart, str] = {
    "sang": "bữa sáng (món nhanh, đủ năng lượng)",
    "trua": "bữa trưa",
    "chieu": "bữa tối sắp tới (chiều là lúc đi chợ, sơ chế) hoặc món ăn xế nhẹ",
    "toi": "bữa tối",
    "khuya": "món nhẹ bụng, dễ tiêu cho bữa khuya, hoặc lên thực đơn ngày mai",
}
_WEEKDAYS = ("Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật")


def vietnam_now(now: datetime | None = None) -> datetime:
    return (now or datetime.now(VIETNAM)).astimezone(VIETNAM)


def day_part(now: datetime | None = None) -> DayPart:
    local = vietnam_now(now)
    minute = local.hour * 60 + local.minute
    part: DayPart = "khuya"
    for start, name in DAY_PARTS:
        if minute >= start:
            part = name
    return part


def current_meal(now: datetime | None = None) -> str:
    """Bữa đang tới theo giờ Việt Nam: chiều chuẩn bị bữa tối, khuya chỉ gợi món nhẹ."""
    return {
        "sang": "sang",
        "trua": "trua",
        "chieu": "toi",
        "toi": "toi",
        "khuya": "an nhe",
    }[day_part(now)]


def moment_block(now: datetime | None = None) -> str:
    """Cho AI biết giờ Việt Nam hiện tại để gợi ý đúng bữa."""
    local = vietnam_now(now)
    part = day_part(local)
    return (
        f"<thoi_diem>Bây giờ là {local:%H:%M} {_WEEKDAYS[local.weekday()]} {local:%d/%m/%Y} "
        f"(giờ Việt Nam), {_PART_LABEL[part]['vi']}. Khi người dùng hỏi ăn gì mà không nói bữa "
        f"nào, hiểu là {_PART_HINT[part]}.</thoi_diem>"
    )


def day_part_label(now: datetime | None, language: Language) -> str:
    return _PART_LABEL[day_part(now)][language]


def _context(intent: Intent, language: Language) -> str:
    bits: list[str] = []
    if intent.meal:
        bits.append(("cho " if language == "vi" else "for ") + MEAL_LABEL[intent.meal][language])
    if intent.max_minutes:
        bits.append(
            f"dưới {intent.max_minutes} phút"
            if language == "vi"
            else f"under {intent.max_minutes} min"
        )
    if intent.include:
        joined = ", ".join(ingredient_label(word, language) for word in intent.include)
        bits.append(f"có {joined}" if language == "vi" else f"with {joined}")
    if intent.said_exclude:
        joined = ", ".join(ingredient_label(word, language) for word in intent.said_exclude)
        bits.append(f"không {joined}" if language == "vi" else f"without {joined}")
    if intent.servings:
        bits.append(
            f"cho {intent.servings} người" if language == "vi" else f"for {intent.servings}"
        )
    bits.extend(traits.labels(intent.traits, language))
    return f" ({' · '.join(bits)})" if bits else ""


def _names(entries: list[RecipeEntry], language: Language) -> str:
    """Tên món in đậm nối thành một câu; thẻ món bên dưới đã có ảnh, thời gian, vùng miền."""
    names = [f"**{entry.name}**" for entry in entries]
    joiner = " và " if language == "vi" else " and "
    if len(names) <= 1:
        return "".join(names)
    return ", ".join(names[:-1]) + joiner + names[-1]


def _follow_ups(intent: Intent, language: Language, rng: random.Random) -> list[str]:
    if language == "en":
        base = [
            "Show me other dishes",
            "Something quicker",
            "Make it vegetarian",
            "Build a full meal",
        ]
    else:
        base = ["Đổi món khác", "Món nhanh hơn", "Chuyển sang món chay", "Gợi ý cả mâm cơm"]
    extra = [item for item in SUGGESTIONS[language] if item not in base]
    rng.shuffle(extra)
    return base[:3] + extra[:1]


SUGGEST_TAILS: dict[Language, tuple[str, ...]] = {
    "vi": (
        "",
        "",
        " Chưa ưng thì bảo mình đổi món khác.",
        " Bấm vào món để xem công thức chi tiết.",
        " Muốn nhanh hơn hay chuyển sang món chay thì nói mình nhé.",
    ),
    "en": ("", " Tap a dish for the recipe.", " Want other ideas? Just ask."),
}
_SENTENCE_END = re.compile(r"(?<=[.!?;])\s+")
# Từ chức năng không dùng để dò tên món khi chưa hiểu câu hỏi.
_SEARCH_STOP_TEXT = (
    "la gi co khong the nao sao vay nhe nha a oi minh toi ban em anh chi duoc lam cho "
    "voi an nau hom nay muon biet hoi"
)
_SEARCH_STOP = frozenset(_SEARCH_STOP_TEXT.split())
STEP_CHARS = 220


def _brief(step: str, limit: int = STEP_CHARS) -> str:
    """Rút gọn một bước dài về một hai câu đầu (đủ ý), không cắt giữa chữ."""
    text = " ".join(step.split())
    if len(text) <= limit:
        return text
    kept = ""
    for sentence in _SENTENCE_END.split(text):
        if kept and len(kept) + len(sentence) + 1 > limit:
            break
        kept = f"{kept} {sentence}".strip()
    if len(kept) > limit:
        kept = kept[:limit].rsplit(" ", 1)[0] + "…"
    return kept


def _recipe_actions(slugs: tuple[str, ...], catalog: list[RecipeEntry]) -> list[dict[str, str]]:
    by_slug = {entry.slug: entry for entry in catalog}
    return [
        {"label": f"Xem {by_slug[slug].name}", "to": f"/recipes/{slug}"}
        for slug in slugs
        if slug in by_slug
    ][:2]


def _howto_reply(intent: Intent, catalog: list[RecipeEntry], rng: random.Random) -> EngineReply:
    """Cách nấu một món trong kho: đủ các bước (rút gọn từng bước) và mẹo đúng ý người hỏi."""
    entry = intent.recipe
    assert entry is not None
    alias = f" (hay còn gọi là {intent.alias.lower()})" if intent.alias else ""
    meta = f"khoảng {entry.minutes} phút · {entry.difficulty.lower()} · {entry.servings} người"
    lines = [f"**{entry.name}**{alias} — {meta}."]
    if entry.prep_steps:
        lines += ["", "**Sơ chế**", *(f"- {_brief(step)}" for step in entry.prep_steps)]
    if entry.steps:
        lines += [
            "",
            "**Cách làm**",
            *(f"- Bước {i}: {_brief(step)}" for i, step in enumerate(entry.steps, start=1)),
        ]
    if not (entry.prep_steps or entry.steps):
        lines += ["", entry.excerpt]
    if intent.tip:
        lines += ["", f"**{intent.tip.title}**", *(f"- {b}" for b in intent.tip.bullets[:4])]
    elif entry.tips:
        lines += ["", "**Mẹo nhỏ**", *(f"- {tip}" for tip in entry.tips[:2])]
    closing = rng.choice(
        (
            "Định lượng chi tiết và chế độ nấu từng bước có trong trang công thức.",
            "Mở công thức để chỉnh khẩu phần và nghe đọc từng bước.",
            "",
        )
    )
    if closing:
        lines += ["", closing]
    return EngineReply(
        content="\n".join(lines),
        recipes=[entry],
        suggestions=[f"Món ăn kèm với {entry.name}", "Gợi ý cả mâm cơm"],
        intent=intent,
    )


def _tip_reply(intent: Intent, catalog: list[RecipeEntry], rng: random.Random) -> EngineReply:
    """Trả lời thẳng câu hỏi kỹ thuật/xử lý sự cố bằng mẹo bếp; không chèn thẻ món."""
    tip = intent.tip
    assert tip is not None
    lead = tip.intro or rng.choice(
        ("Bạn thử mấy cách này:", "Vài cách hay dùng:", "Làm thế này nhé:")
    )
    body = "\n".join(f"- {bullet}" for bullet in tip.bullets[:6])
    actions = _recipe_actions(tip.slugs, catalog)
    return EngineReply(
        content=f"{lead}\n{body}",
        actions=actions,
        suggestions=[f"Cách nấu {action['label'].removeprefix('Xem ')}" for action in actions][:2],
        intent=intent,
    )


def _unknown_dish_reply(intent: Intent, language: Language) -> EngineReply:
    """Món kho chưa có: nói thật, không đoán định lượng, không chèn món ngẫu nhiên."""
    dish = intent.dish or ("Món này" if language == "vi" else "That dish")
    related = intent.candidates
    actions = [
        {"label": "Xem kho món" if language == "vi" else "Browse recipes", "to": "/recipes"},
        {"label": "Đề xuất món" if language == "vi" else "Submit a recipe", "to": "/submit-recipe"},
    ]
    if language == "en":
        near = f" Closest in our catalog: {_names(related, language)}." if related else ""
        content = (
            f"**{dish}** isn't in the Bếp Việt recipe catalog yet, so I won't guess amounts "
            f"for you.{near} You can browse the catalog or submit the recipe for the team to add."
        )
        return EngineReply(content=content, recipes=related, actions=actions, intent=intent)
    near = f" Trong kho có món gần giống: {_names(related, language)}." if related else ""
    content = (
        f"**{dish}** hiện chưa có trong kho công thức của Bếp Việt, và lúc này mình chưa tra cứu "
        f"được nguồn bên ngoài nên không muốn đưa định lượng phỏng đoán.{near} Bạn có thể xem các "
        "món đang có trong Kho món, hoặc gửi công thức qua **Đề xuất món** để đội ngũ bổ sung."
    )
    return EngineReply(content=content, recipes=related, actions=actions, intent=intent)


# Món đắt hoặc cầu kỳ không hợp thực đơn tiết kiệm hằng ngày.
_PRICEY = (
    "bo",
    "tom",
    "cua",
    "muc",
    "be be",
    "ech",
    "de",
    "oc",
    "hen",
    "ngheu",
    "vit",
    "ngan",
    "luon",
    "ca hoi",
)
_PLAN_SLOTS = (("Món mặn",), ("Món canh",), ("Món rau",))


def _plan_reply(
    intent: Intent,
    catalog: list[RecipeEntry],
    language: Language,
    *,
    avoid: set[str],
    rng: random.Random,
) -> EngineReply:
    """Thực đơn nhiều ngày: mỗi ngày một món mặn, một canh, một rau; không trùng món."""
    days = intent.plan_days or 7
    budget = intent.budget
    thrifty = intent.thrifty or budget is not None
    # Lọc kiêng/món đắt một lần cho cả tuần thay vì lọc lại ở từng bữa.
    banned = [*intent.exclude, *(_PRICEY if thrifty else ())]
    pool = [
        entry
        for entry in catalog
        if entry.minutes <= (intent.max_minutes or 60)
        and everyday(entry)
        and not (entry.category == "Món mặn" and entry.name_norm.split()[0] in _STARCH_HEADS)
        and not any(_contains(entry, word) for word in banned)
    ] or catalog
    used = set(avoid)
    plan: list[list[RecipeEntry]] = []
    for _ in range(days):
        meal: list[RecipeEntry] = []
        for categories in _PLAN_SLOTS:
            sub = replace(
                intent,
                kind="suggest",
                categories=set(categories),
                full_meal=False,
                exclude=[],
                include=[],
                max_minutes=None,
            )
            picks, _ = pick_recipes(sub, pool, avoid=used, limit=1, rng=rng)
            if picks and picks[0].slug not in used:
                meal.append(picks[0])
                used.add(picks[0].slug)
        if meal:
            plan.append(meal)
    if not plan:
        return EngineReply(content=TEXT["none"][language][0], intent=intent)
    action = {
        "label": "Mở Kế hoạch" if language == "vi" else "Open Planner",
        "to": "/planner",
    }
    if language == "en":
        rows = "\n".join(
            f"- Day {i}: " + " · ".join(f"**{e.name}**" for e in meal)
            for i, meal in enumerate(plan, start=1)
        )
        content = (
            f"A {len(plan)}-day plan (main, soup, greens):\n{rows}\n\nSave it in the **Planner** "
            "to get a merged shopping list."
        )
        return EngineReply(content=content, recipes=plan[0], actions=[action], intent=intent)
    people = intent.servings
    head = f"Thực đơn {len(plan)} ngày" + (f" cho {people} người" if people else "")
    money = ""
    if budget:
        per_day = budget / len(plan) / max(1, people or 1)
        money = (
            f" Ngân sách khoảng {budget // 1000}k, tức chừng {round(per_day / 1000)}k mỗi người "
            "mỗi ngày — khá chặt, nên mình chọn món từ trứng, đậu phụ, thịt heo, gà, cá và rau "
            "theo mùa, bỏ qua bò và hải sản."
            if per_day < 60_000
            else f" Ngân sách khoảng {budget // 1000}k là đủ thoải mái cho các món dưới đây."
        )
    rows = "\n".join(
        f"- {_WEEKDAYS[i % 7] if len(plan) == 7 else f'Ngày {i + 1}'}: "
        + " · ".join(f"**{entry.name}**" for entry in meal)
        for i, meal in enumerate(plan)
    )
    tips_line = (
        "Mẹo giữ chi phí: đi chợ 2–3 lần/tuần, mua rau đúng mùa, nấu một lần dùng hai bữa "
        "(món kho, món rim) và tận dụng nước luộc làm canh."
        if thrifty
        else "Các món đều là cơm nhà quen thuộc, nấu dưới một tiếng."
    )
    content = (
        f"{head}, mỗi ngày một món mặn, một canh, một rau.{money}\n{rows}\n\n{tips_line} "
        "Lưu vào **Kế hoạch nấu ăn** để chỉnh từng bữa và có danh sách đi chợ tự gộp nguyên liệu."
    )
    return EngineReply(
        content=content,
        recipes=plan[0],
        actions=[action],
        suggestions=["Đổi thực đơn khác", "Thực đơn chay 3 ngày"],
        intent=intent,
    )


def reply(
    message: str,
    catalog: list[RecipeEntry],
    *,
    language: Language = "vi",
    avoid: set[str] | None = None,
    attachment_text: str = "",
    has_images: bool = False,
    now: datetime | None = None,
    rng: random.Random | None = None,
    preferences: Preferences | None = None,
    hints: bool = True,
) -> EngineReply:
    """``hints=False``: bỏ lời mời "bấm vào món/đổi món" để hội thoại không lặp lại gợi ý."""
    rng = rng or random.Random()
    combined = f"{message}\n{attachment_text}".strip()
    intent = parse_intent(combined, catalog)
    intent.said_exclude = list(intent.exclude)
    intent = apply_preferences(intent, preferences)

    def pick_text(key: str) -> str:
        return rng.choice(TEXT[key][language])

    if has_images and not message.strip() and not attachment_text.strip():
        content = pick_text("image_only")
        return EngineReply(content=content, suggestions=SUGGESTIONS[language][:4], intent=intent)

    if intent.kind == "off_topic":
        return EngineReply(
            content=pick_text("fallback"), suggestions=SUGGESTIONS[language][:3], intent=intent
        )

    if intent.kind == "tip" and intent.tip:
        return _tip_reply(intent, catalog, rng)

    if intent.kind == "unknown_dish":
        return _unknown_dish_reply(intent, language)

    if intent.kind == "plan":
        return _plan_reply(intent, catalog, language, avoid=avoid or set(), rng=rng)

    wants_steps = intent.tip is not None or asks_how_to(combined)
    if intent.kind == "recipe" and intent.recipe and language == "vi" and wants_steps:
        return _howto_reply(intent, catalog, rng)

    if intent.kind == "recipe" and intent.recipe:
        entry = intent.recipe
        ingredients = ", ".join(sorted(set(entry.ingredients))[:8])
        if language == "vi":
            content = (
                f"**{entry.name}** — {entry.excerpt}\n\n"
                f"- Thời gian: khoảng {entry.minutes} phút · độ khó {entry.difficulty.lower()}\n"
                f"- Khẩu phần gốc: {entry.servings} người\n"
                f"- Nguyên liệu chính: {ingredients}\n\n"
                "Mở công thức để xem từng bước, chỉnh khẩu phần và nghe đọc hướng dẫn nhé!"
            )
            suggestions = [f"Món ăn kèm với {entry.name}", "Món khác tương tự", "Gợi ý cả mâm cơm"]
        else:
            content = (
                f"**{entry.name}** — {entry.excerpt}\n\n"
                f"- Time: about {entry.minutes} min\n- Serves {entry.servings}\n\n"
                "Open the recipe for step-by-step instructions and read-aloud mode."
            )
            suggestions = ["Similar dishes", "Build a full meal"]
        return EngineReply(content=content, recipes=[entry], suggestions=suggestions, intent=intent)

    if intent.kind == "pick" and intent.candidates:
        lead = (
            "Có vài món trùng tên bạn nhắc, bạn muốn xem món nào?"
            if language == "vi"
            else "A few dishes match that name — which one?"
        )
        return EngineReply(
            content=f"{lead} {_names(intent.candidates, language)}.",
            recipes=intent.candidates,
            suggestions=[
                (f"Cách nấu {e.name}" if language == "vi" else f"How to cook {e.name}")
                for e in intent.candidates
            ],
            intent=intent,
        )

    if intent.kind == "suggest":
        if (
            intent.meal is None
            and not intent.categories
            and _has(_norm(combined), "hom nay", "today")
        ):
            intent.meal = current_meal(now)
        if intent.diet:
            # Bữa hợp chế độ ăn: một món đạm nạc, một món rau, một món canh (đã lọc món hại).
            picks = compose_meal(intent, catalog, avoid=avoid or set(), rng=rng)
            if len(picks) < 3:
                extra, _ = pick_recipes(intent, catalog, avoid=avoid, limit=3, rng=rng)
                picks += [entry for entry in extra if entry not in picks][: 3 - len(picks)]
            label = DIET_LABEL.get(intent.diet, "")
            if not picks:
                return EngineReply(
                    content=pick_text("none"), suggestions=SUGGESTIONS[language][:4], intent=intent
                )
            if language == "vi":
                lead = rng.choice(
                    (
                        f"Mấy món hợp với {label} mà vẫn ngon:",
                        f"Với {label}, bạn có thể thử:",
                        f"Gợi ý một bữa nhẹ nhàng cho {label}:",
                    )
                )
                content = f"{lead} {_names(picks, language)}.\n\n{DIET_NOTE[intent.diet]}"
            else:
                content = (
                    f"Some gentler options: {_names(picks, language)}. This is general eating "
                    "guidance, not medical advice — please check with your doctor."
                )
            return EngineReply(
                content=content,
                recipes=picks,
                suggestions=_follow_ups(intent, language, rng),
                intent=intent,
            )
        if intent.full_meal:
            picks = compose_meal(intent, catalog, avoid=avoid or set(), rng=rng)
            lead = pick_text("meal_intro").format(context=_context(intent, language))
            exact = True
        else:
            if intent.meal is None and not (intent.categories or intent.include or intent.regions):
                intent.meal = current_meal(now)
            picks, exact = pick_recipes(intent, catalog, avoid=avoid, limit=3, rng=rng)
            lead = pick_text("suggest_intro" if exact else "suggest_loose").format(
                context=_context(intent, language)
            )
        if not picks:
            return EngineReply(
                content=pick_text("none"), suggestions=SUGGESTIONS[language][:4], intent=intent
            )
        names = _names(picks, language)
        # Lời mời cuối câu chỉ thỉnh thoảng và đổi cách nói, để không lặp một câu mọi lượt.
        tail = rng.choice(SUGGEST_TAILS[language]) if hints else ""
        if intent.servings and language == "vi":
            servings = intent.servings
            tail = f" Chọn {servings} khẩu phần ở trang món để tự chỉnh định lượng." + tail
        return EngineReply(
            content=f"{lead} {names}.{tail}",
            recipes=picks,
            suggestions=_follow_ups(intent, language, rng),
            intent=intent,
        )

    if intent.kind == "topic" and intent.topic:
        if intent.topic in {"about", "contact"}:
            content, actions = topic_reply(intent.topic, language)
        else:
            content, actions = TOPIC_TEXT[intent.topic][language]
        return EngineReply(
            content=content,
            actions=actions,
            suggestions=SUGGESTIONS[language][:3],
            intent=intent,
        )

    if intent.kind in ("greeting", "thanks", "help"):
        return EngineReply(
            content=pick_text(intent.kind),
            suggestions=rng.sample(SUGGESTIONS[language], k=min(4, len(SUGGESTIONS[language]))),
            intent=intent,
        )

    # Không rõ ý: thử tìm thẳng trong kho món theo từ khóa.
    words = [
        word for word in masked_norm(combined).split() if len(word) > 1 and word not in _SEARCH_STOP
    ]
    # Chỉ dò tên món với tin nhắn ngắn (thường là tên món); câu dài không rõ ý thường là chuyện
    # ngoài lề, chèn món vào sẽ lạc đề.
    if words and (len(words) <= 4 or asks_for_dishes(combined)):
        scored = sorted(
            (
                (sum(1 for word in words if word in entry.text_norm.split()), entry)
                for entry in catalog
            ),
            key=lambda item: item[0],
            reverse=True,
        )
        hits = [entry for score, entry in scored if score >= max(1, len(words) // 2)][:3]
        if hits:
            lead = (
                "Mình tìm thấy mấy món có thể bạn đang nhắc tới:"
                if language == "vi"
                else "These dishes might be what you mean:"
            )
            return EngineReply(
                content=f"{lead} {_names(hits, language)}.",
                recipes=hits,
                suggestions=SUGGESTIONS[language][:3],
                intent=intent,
            )
    return EngineReply(
        content=pick_text("fallback"),
        suggestions=SUGGESTIONS[language][:4],
        intent=intent,
    )


def candidate_recipes(
    message: str,
    catalog: list[RecipeEntry],
    *,
    avoid: set[str],
    limit: int = 10,
    preferences: Preferences | None = None,
) -> list[RecipeEntry]:
    """Danh sách món liên quan để đưa vào ngữ cảnh cho AI."""
    intent = apply_preferences(parse_intent(message, catalog), preferences)
    related = [intent.recipe] if intent.recipe else []
    picks, _ = pick_recipes(intent, catalog, avoid=avoid, limit=limit)
    seen = {entry.slug for entry in related}
    return related + [entry for entry in picks if entry.slug not in seen][: limit - len(related)]
