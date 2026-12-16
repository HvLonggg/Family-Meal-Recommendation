"""Chú Rồng gợi ý món theo nguyên liệu người dùng có và khi người dùng tự nêu một món.

Gồm: tách danh sách nguyên liệu (có/không dấu, định lượng, gõ sai), xếp món theo độ phủ và chỉ rõ
"cần thêm", món ngoài kho (AI có tra cứu: gắn nhãn, không gắn thẻ; không có AI: nói thật), món
có/không có trong kho, kiêng/dị ứng, giọng điệu (không lặp câu mở đầu, độ dài vừa phải) và một
bộ đánh giá trên kho món thật: thẻ món luôn dùng tới nguyên liệu người dùng có.
"""

from __future__ import annotations

import random
from collections.abc import Generator
from typing import Any

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import models as database_models  # noqa: F401
from app.db.base import Base
from app.modules.assistant import ai, engine, knowledge, pantry, rag, seed, service
from app.modules.assistant.schemas import ChatRequest
from app.modules.recipes.search import normalize_search
from tests.assistant_catalog import SNAPSHOT, load_snapshot


def entry(
    slug: str, name: str, ingredients: list[str], *, category: str = "Món mặn"
) -> engine.RecipeEntry:
    norms = tuple(normalize_search(item) for item in ingredients)
    name_norm = normalize_search(name)
    return engine.RecipeEntry(
        slug=slug,
        name=name,
        excerpt=f"{name} ngon cơm.",
        region="Bắc",
        category=category,
        difficulty="Dễ",
        minutes=25,
        servings=4,
        image_path="",
        name_norm=name_norm,
        text_norm=name_norm,
        ingredient_text=" | ".join((*(engine._fuse(n) for n in norms), engine._fuse(name_norm))),
        ingredients=norms,
        meal_types=("trua", "toi"),
        methods=(),
        spicy=0,
        ingredient_names=tuple(ingredients),
    )


TRUNG_SOT = entry(
    "trung-sot-ca-chua", "Trứng sốt cà chua", ["Trứng gà", "Cà chua", "Hành lá", "Muối"]
)
THIT_KHO = entry(
    "thit-kho-trung",
    "Thịt kho trứng",
    ["Thịt ba chỉ", "Trứng vịt", "Nước dừa tươi", "Nước mắm", "Đường", "Tỏi"],
)
CANH_CHUA = entry("canh-chua-ca", "Canh chua cá", ["Cá lóc", "Cà chua", "Dứa", "Me chín"])
FLAN = entry("banh-flan", "Bánh flan", ["Trứng gà", "Sữa đặc"], category="Món tráng miệng")
TOM_RANG = entry("tom-rang", "Tôm rang thịt ba chỉ", ["Tôm tươi", "Thịt ba chỉ", "Hành tím"])
BO_LUC_LAC = entry("bo-luc-lac", "Bò lúc lắc", ["Thịt thăn bò", "Ớt chuông", "Hành tây"])
DAU_NAM = entry("dau-hu-xao-nam", "Đậu hũ xào nấm", ["Đậu hũ trắng", "Nấm rơm", "Hành lá"])
CATALOG = [TRUNG_SOT, THIT_KHO, CANH_CHUA, FLAN, TOM_RANG, BO_LUC_LAC, DAU_NAM]


def detect(message: str, catalog: list[engine.RecipeEntry] = CATALOG) -> list[str]:
    found = pantry.detect(message, catalog, asks_dishes=engine.asks_for_dishes(message))
    return [item.norm for item in found.items] if found else []


# ---------------------------------------------------------------------------
# Tách nguyên liệu.
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    "message",
    [
        "nhà còn thịt ba chỉ, trứng, cà chua thì nấu gì",
        "nha con thit ba chi, trung, ca chua thi nau gi",
        "Tủ lạnh còn 300g thịt ba chỉ, 2 quả trứng và ít cà chua thôi, gợi ý giúp mình",
        "mình có thịt ba chỉ với trứng, với cả cà chua nữa",
    ],
)
def test_ingredients_parse_with_or_without_diacritics_and_amounts(message: str) -> None:
    assert detect(message) == ["thit ba chi", "trung", "ca chua"]


def test_labels_keep_the_users_wording_or_the_catalog_spelling() -> None:
    accented = pantry.detect("nhà còn thịt ba chỉ và cà chua", CATALOG, asks_dishes=False)
    plain = pantry.detect("nha con thit ba chi va ca chua", CATALOG, asks_dishes=False)
    assert accented and [item.label for item in accented.items] == ["thịt ba chỉ", "cà chua"]
    # Gõ không dấu: hiển thị theo tên nguyên liệu trong kho (có dấu).
    assert plain and [item.label for item in plain.items] == ["thịt ba chỉ", "cà chua"]


def test_small_typos_are_corrected_but_real_variants_are_kept() -> None:
    assert detect("minh co ca chau voi dau hu trangg") == ["ca chua", "dau hu trang"]
    # "cá hồi" là một loại cá, không bị "sửa" thành món cá khác.
    assert detect("nhà còn cá hồi với cà chua") == ["ca hoi", "ca chua"]


def test_english_ingredient_list() -> None:
    assert detect("I have eggs, tomatoes and pork belly, what can I cook?") == [
        "trung",
        "ca chua",
        "thit ba chi",
    ]


@pytest.mark.parametrize(
    "message",
    [
        "nhà có 4 người",
        "gợi ý món có nấm cho bữa trưa",
        "món bò lúc lắc có không?",
        "mình muốn nấu bánh xèo",
        "tôi có thể nấu gì tối nay",
        "cách nấu thịt kho trứng",
    ],
)
def test_not_an_ingredient_list(message: str) -> None:
    assert detect(message) == []


# ---------------------------------------------------------------------------
# Xếp món theo độ phủ nguyên liệu.
# ---------------------------------------------------------------------------
def _items(*pairs: str) -> list[pantry.Item]:
    return [pantry.Item(norm=normalize_search(word), label=word) for word in pairs]


def test_ranking_prefers_coverage_and_lists_only_real_missing_items() -> None:
    ranked = pantry.rank(_items("trứng", "cà chua"), CATALOG)
    by_slug = {match.entry.slug: match for match in ranked}
    assert ranked[0].entry is TRUNG_SOT
    assert ranked[0].missing == () and ranked[0].good
    # Gia vị cơ bản (nước mắm, đường, tỏi) không bị tính là "cần thêm".
    assert by_slug["thit-kho-trung"].missing == ("thịt ba chỉ", "nước dừa tươi")
    assert set(by_slug["canh-chua-ca"].missing) == {"cá lóc", "dứa", "me chín"}
    assert "bo-luc-lac" not in by_slug  # không dùng nguyên liệu nào của người dùng


def test_staples_are_recognized() -> None:
    for name in ("nuoc mam", "hanh tim", "toi bam", "dau an", "ot tuoi", "nuoc dua tuoi"):
        expected = name != "nuoc dua tuoi"
        assert pantry.is_staple(name) is expected, name
    assert not pantry.is_staple("ot chuong")
    assert not pantry.is_staple("hanh tay")


def test_homographs_typed_with_accents_do_not_cross_match() -> None:
    coconut = entry("che-dua", "Chè dừa", ["Nước cốt dừa", "Đậu xanh"])
    ranked = pantry.rank(_items("dứa"), [coconut, CANH_CHUA])
    assert [match.entry.slug for match in ranked] == ["canh-chua-ca"]


# ---------------------------------------------------------------------------
# Trả lời ở chế độ nội bộ.
# ---------------------------------------------------------------------------
def test_local_pantry_reply_names_what_to_buy_and_skips_desserts() -> None:
    reply = engine.reply(
        "nhà còn trứng, cà chua, thịt ba chỉ thì nấu gì", CATALOG, rng=random.Random(1)
    )
    assert reply.intent.kind == "suggest" and reply.intent.pantry
    slugs = [recipe.slug for recipe in reply.recipes]
    assert slugs[0] == "trung-sot-ca-chua"
    assert "banh-flan" not in slugs
    assert "cần thêm" in reply.content
    assert reply.content.count("?") <= 1


def test_restrictions_from_memory_filter_pantry_dishes() -> None:
    prefs = engine.Preferences(exclude=["tom"])
    reply = engine.reply(
        "nhà còn tôm với thịt ba chỉ, nấu gì", CATALOG, preferences=prefs, rng=random.Random(2)
    )
    assert reply.recipes
    assert all(not engine._contains(recipe, "tom") for recipe in reply.recipes)
    vegetarian = engine.Preferences(vegetarian=True)
    veg = engine.reply("có đậu phụ với nấm", CATALOG, preferences=vegetarian)
    assert all(recipe.category == "Món chay" for recipe in veg.recipes)


def test_weak_catalog_match_is_honest_in_local_mode() -> None:
    reply = engine.reply("nhà còn tôm và dứa thì nấu gì", CATALOG, rng=random.Random(3))
    assert "món ngoài kho" in reply.content
    # Thẻ món chỉ là món thật trong kho.
    assert {recipe.slug for recipe in reply.recipes} <= {item.slug for item in CATALOG}


def test_proposed_dish_in_catalog_gets_its_card() -> None:
    reply = engine.reply("món bò lúc lắc có không?", CATALOG, rng=random.Random(4))
    assert reply.intent.kind == "recipe" and reply.intent.proposed
    assert [recipe.slug for recipe in reply.recipes] == ["bo-luc-lac"]
    assert "Nguyên liệu chính: thịt thăn bò, ớt chuông, hành tây" in reply.content


def test_proposed_dish_not_in_catalog_is_said_warmly_without_fake_cards() -> None:
    reply = engine.reply("mình muốn nấu bò bít tết", CATALOG, rng=random.Random(5))
    assert reply.intent.kind == "unknown_dish" and reply.intent.proposed
    assert reply.intent.dish == "Bò bít tết"
    assert "chưa có trong kho" in reply.content
    assert reply.recipes == []
    assert {"label": "Đề xuất món này cho Bếp Việt", "to": "/submit-recipe"} in reply.actions


@pytest.mark.parametrize(
    "message",
    ["mình muốn ăn cay", "muốn nấu món gì đó nhanh", "mình muốn nấu cho 4 người", "muốn ăn lẩu"],
)
def test_vague_wishes_are_not_dish_proposals(message: str) -> None:
    assert engine.parse_intent(message, CATALOG).kind != "unknown_dish"


# ---------------------------------------------------------------------------
# Giọng điệu.
# ---------------------------------------------------------------------------
def test_consecutive_replies_do_not_repeat_the_opener_and_stay_short() -> None:
    message = "nhà còn trứng, cà chua thì nấu gì"
    for seed_value in range(25):
        first = engine.reply(message, CATALOG, rng=random.Random(seed_value))
        second = engine.reply(
            message, CATALOG, rng=random.Random(seed_value + 100), previous=first.content
        )
        assert first.content.splitlines()[0] != second.content.splitlines()[0]
        assert first.content.splitlines()[-1] != second.content.splitlines()[-1]
        for content in (first.content, second.content):
            assert 80 < len(content) < 700
            assert content.count("?") <= 1
            assert len([line for line in content.splitlines() if line.startswith("- ")]) <= 3


def test_english_pantry_reply_is_in_english() -> None:
    reply = engine.reply(
        "I have eggs and tomatoes, what can I cook?", CATALOG, language="en", rng=random.Random(6)
    )
    assert reply.recipes and reply.recipes[0].slug == "trung-sot-ca-chua"
    assert "uses your eggs and tomatoes" in reply.content
    assert "cần thêm" not in reply.content


# ---------------------------------------------------------------------------
# Kho món thật: chế độ AI (giả lập) và bộ đánh giá chế độ nội bộ.
# ---------------------------------------------------------------------------
needs_snapshot = pytest.mark.skipif(not SNAPSHOT.exists(), reason="Thiếu bản chụp kho món.")


@pytest.fixture(scope="module")
def real_catalog() -> Generator[sessionmaker[Session], None, None]:
    bind = create_engine(
        "sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(bind)
    factory = sessionmaker(bind=bind, autoflush=False, expire_on_commit=False)
    with factory() as session:
        load_snapshot(session)
        seed.seed_knowledge_documents(session)
        knowledge.sync_documents(session)
    yield factory
    Base.metadata.drop_all(bind)
    bind.dispose()


def _draft(
    factory: sessionmaker[Session], message: str, history: list[tuple[str, str]] | None = None
) -> service._Draft:
    with factory() as session:
        return service._draft_reply(
            session,
            payload=ChatRequest(message=message),
            user=None,
            history=history or [],
            avoid=set(),
            files=[],
            attachment_text="",
            tone="friendly",
        )


@needs_snapshot
def test_ai_mode_weak_pantry_asks_for_labelled_off_catalog_dishes_without_cards(
    real_catalog: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(rag.knowledge, "query_embedding_paused", lambda: True)
    draft = _draft(real_catalog, "nhà còn cá hồi và măng tây thì nấu gì")
    assert draft.ai_args is not None and draft.dishes
    assert draft.ai_args["grounded"] is True
    block = draft.ai_args["knowledge"]
    assert "<nguyen_lieu_san_co>" in block and "món ngoài kho Bếp Việt" in block
    assert "cá hồi" in block and "cần thêm" in block

    catalog_name = draft.candidates[0].name
    draft.ai_args["web_sources"].append(
        {"title": "Báo Ẩm Thực", "url": "https://example.com/ca-hoi", "kind": "web"}
    )
    ai_text = (
        f"Có **{catalog_name}** trong kho, bạn chỉ cần thêm chút thịt.\n\n"
        "**Cá hồi áp chảo măng tây** (món ngoài kho Bếp Việt)\n"
        "- Nguyên liệu: cá hồi, măng tây, bơ, chanh\n"
        "- Bước 1: Thấm khô cá, ướp muối tiêu.\n- Bước 2: Áp chảo da cá 4 phút.\n"
        "- Bước 3: Xào măng tây với bơ.\n\n"
        "**Bò lúc lắc sốt phô mai** (món ngoài kho Bếp Việt) cũng là một ý hay."
    )
    final = service._final_reply(draft, ai_text)
    names = [card["name"] for card in final["recipes"]]
    assert names == [catalog_name]  # không thẻ nào cho món ngoài kho, kể cả "Bò lúc lắc…"
    assert final["mode"] == "ai"
    assert {"title": "Báo Ẩm Thực", "url": "https://example.com/ca-hoi", "kind": "web"} in final[
        "sources"
    ]


@needs_snapshot
def test_ai_mode_strong_pantry_is_not_grounded(
    real_catalog: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(rag.knowledge, "query_embedding_paused", lambda: True)
    draft = _draft(real_catalog, "nhà còn thịt ba chỉ, trứng, cà chua thì nấu gì")
    assert draft.ai_args is not None
    assert draft.ai_args["grounded"] is False
    assert "NGOÀI KHO" not in draft.ai_args["knowledge"]
    assert draft.candidates[0].name in draft.ai_args["knowledge"]


@needs_snapshot
def test_ai_mode_unknown_dish_proposal_is_grounded(
    real_catalog: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(rag.knowledge, "query_embedding_paused", lambda: True)
    draft = _draft(real_catalog, "mình muốn nấu bò bít tết")
    assert draft.ai_args is not None and draft.ai_args["grounded"] is True
    assert "<mon_ngoai_kho>" in draft.ai_args["knowledge"]
    assert draft.fallback["recipes"] == []
    links = [action["to"] for action in draft.fallback["actions"]]
    assert "/submit-recipe" in links


@needs_snapshot
def test_pantry_block_carries_restrictions(real_catalog: sessionmaker[Session]) -> None:
    with real_catalog() as session:
        catalog = engine.load_catalog(session)
    intent = engine.parse_intent("nhà còn tôm, mực với dứa thì nấu gì", catalog)
    intent = engine.apply_preferences(intent, engine.Preferences(exclude=["tom"]))
    block, _, ranked = service._pantry_block(intent, catalog, catalog)
    assert "tuyệt đối không dùng: tôm" in block
    assert ranked and all(not engine._contains(item, "tom") for item in ranked)


EVAL_PROMPTS = [
    "nhà còn thịt ba chỉ, trứng, cà chua thì nấu gì",
    "nha con thit ba chi, trung, ca chua thi nau gi",
    "có đậu phụ với nấm",
    "tủ lạnh còn ít rau muống với 2 quả trứng, làm gì ăn",
    "mình có thịt gà, khoai tây và cà rốt, gợi ý món",
    "nhà còn mực với dứa thì nấu gì",
    "tủ lạnh có bí đỏ với thịt heo xay",
    "còn 500g sườn heo, nấu món gì cho bữa tối",
    "nhà còn cá lóc và cà chua",
    "mình chỉ có đậu hũ, cà chua với hành lá",
    "tôi có tôm, bí xanh thì nấu được gì",
    "nhà còn thịt bò với hành tây, nấu gì nhanh",
    "trong tủ lạnh có cải thảo với nấm kim châm",
    "còn mỗi gói mì với quả trứng",
    "nha minh con suon non va khoai tay",
    "I have chicken and mushrooms, what can I make?",
]


@needs_snapshot
@pytest.mark.parametrize("message", EVAL_PROMPTS)
def test_eval_local_cards_use_the_users_ingredients(
    message: str, real_catalog: sessionmaker[Session]
) -> None:
    with real_catalog() as session:
        catalog = engine.load_catalog(session)
    intent = engine.parse_intent(message, catalog)
    assert intent.kind == "suggest" and intent.pantry, (intent.kind, message)
    reply: dict[str, Any] = _draft(real_catalog, message).fallback
    assert reply["mode"] == "local"
    assert 1 <= len(reply["recipes"]) <= 3, reply["content"]
    by_slug = {item.slug: item for item in catalog}
    haves = [pantry.canon(item.norm) for item in intent.pantry if not pantry.is_staple(item.norm)]
    for card in reply["recipes"]:
        recipe = by_slug[card["slug"]]
        needs = [need for need, _ in pantry.main_ingredients(recipe)]
        assert any(pantry.matches(have, need) for have in haves for need in needs), card["name"]
        assert recipe.category != "Món tráng miệng", card["name"]
        assert f"**{recipe.name}**" in reply["content"]
    assert reply["content"].count("?") <= 1
    assert len(reply["content"]) < 700
