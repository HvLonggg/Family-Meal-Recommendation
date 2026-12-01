"""Bộ đánh giá Chú Rồng trên kho món thật, chế độ nội bộ (không có AI).

Gồm các câu hỏi thật đã trả lời sai ở production (khớp nhầm "của"→cua, "bị"→bí, "1 tuần"→bữa phụ,
cắt bớt bước nấu, mô tả món thay vì trả lời "vì sao") và thêm nhiều câu tiếng Việt đa dạng. Mỗi câu
kiểm tra ý định và các tính chất chính: không chèn món khi hỏi mẹo/ngoài phạm vi, không gợi ý đồ
ngọt cho người tiểu đường, đủ các bước khi hỏi cách nấu…
"""

from __future__ import annotations

import random
from collections.abc import Callable, Generator
from dataclasses import dataclass, field
from typing import Any

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import models as database_models  # noqa: F401
from app.db.base import Base
from app.modules.assistant import ai, engine, knowledge, rag, seed, service
from app.modules.assistant.schemas import ChatRequest
from tests.assistant_catalog import SNAPSHOT, load_snapshot

pytestmark = pytest.mark.skipif(not SNAPSHOT.exists(), reason="Thiếu bản chụp kho món.")

Reply = dict[str, Any]


@dataclass(frozen=True)
class Case:
    message: str
    kind: str
    cards: bool | None = None  # True: phải có thẻ món; False: không được có; None: tùy
    contains: tuple[str, ...] = ()
    absent: tuple[str, ...] = ()
    check: Callable[[Reply, dict[str, engine.RecipeEntry]], None] | None = None
    actions: tuple[str, ...] = field(default=())


def _no_dessert(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
    for card in reply["recipes"]:
        entry = catalog[card["slug"]]
        assert entry.category != "Món tráng miệng", entry.name
        assert engine.diet_ok(entry, "diabetes"), entry.name


def _diet(name: str) -> Callable[[Reply, dict[str, engine.RecipeEntry]], None]:
    def check(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
        assert len(reply["recipes"]) >= 2
        for card in reply["recipes"]:
            assert engine.diet_ok(catalog[card["slug"]], name), card["name"]

    return check


def _all_steps(slug: str) -> Callable[[Reply, dict[str, engine.RecipeEntry]], None]:
    def check(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
        entry = catalog[slug]
        assert [card["slug"] for card in reply["recipes"]] == [slug]
        assert entry.steps, "món mẫu phải có bước nấu"
        for number in range(1, len(entry.steps) + 1):
            assert f"Bước {number}:" in reply["content"], number
        for step in (*entry.prep_steps, *entry.steps):
            assert engine._brief(step)[:40] in reply["content"]

    return check


def _main_ingredients(*words: str) -> Callable[[Reply, dict[str, engine.RecipeEntry]], None]:
    def check(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
        names = [engine.normalize_search(card["name"]) for card in reply["recipes"]]
        assert names and all(word in names[0] for word in words), names
        assert all(catalog[c["slug"]].category != "Món tráng miệng" for c in reply["recipes"])

    return check


def _quick_dinner(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
    entries = [catalog[card["slug"]] for card in reply["recipes"]]
    assert entries and all(entry.minutes <= 30 for entry in entries)
    assert any(entry.category == "Món mặn" for entry in entries)


def _week_plan(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
    for day in ("Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"):
        assert f"- {day}:" in reply["content"]
    _no_dessert(reply, catalog)


def _has_ingredient(word: str) -> Callable[[Reply, dict[str, engine.RecipeEntry]], None]:
    def check(reply: Reply, catalog: dict[str, engine.RecipeEntry]) -> None:
        assert reply["recipes"]
        assert all(engine._contains(catalog[c["slug"]], word) for c in reply["recipes"])

    return check


CASES = [
    # --- Câu hỏi thật ở production ---
    Case(
        "cách làm thịt kho tàu không bị khô",
        "recipe",
        cards=True,
        contains=("thịt kho tàu", "không bị khô", "lửa nhỏ"),
        absent=("Mình tìm thấy",),
        check=_all_steps("thit-kho-trung"),
    ),
    Case(
        "vì sao luộc rau muống bị thâm, làm sao cho xanh",
        "tip",
        cards=False,
        contains=("đậy vung", "nước lạnh"),
        absent=("Loại món", "Nguyên liệu chính"),
    ),
    Case(
        "tôi có trứng, cà chua, hành lá thì nấu được món gì",
        "suggest",
        cards=True,
        check=_main_ingredients("trung", "ca chua"),
    ),
    Case(
        "món gì tốt cho người tiểu đường mà vẫn ngon",
        "suggest",
        cards=True,
        contains=("bác sĩ",),
        absent=("bữa phụ",),
        check=_no_dessert,
    ),
    Case(
        "cách làm bánh croissant",
        "unknown_dish",
        cards=False,
        contains=("Bánh croissant", "chưa có trong kho"),
        actions=("/recipes", "/submit-recipe"),
    ),
    Case(
        "so sánh phở bắc và phở nam khác nhau thế nào",
        "tip",
        cards=False,
        contains=("Phở Bắc", "Phở Nam", "tương đen"),
        absent=("nấm",),
        actions=("/recipes/pho-bo-ha-noi",),
    ),
    Case("thủ đô của Pháp là gì", "off_topic", cards=False, contains=("ngoài phạm vi",)),
    Case(
        "nấu cơm bị nhão thì cứu sao",
        "tip",
        cards=False,
        contains=("xới", "hơi nước"),
        absent=("bí",),
    ),
    Case(
        "gợi ý thực đơn 1 tuần tiết kiệm 500k cho 2 người",
        "plan",
        cards=True,
        contains=("7 ngày", "500k", "Kế hoạch nấu ăn"),
        absent=("bữa phụ",),
        check=_week_plan,
        actions=("/planner",),
    ),
    Case(
        "hôm nay mệt quá không muốn nấu",
        "fallback",
        cards=False,
        absent=("Thương bạn ghê", "ấm lòng"),
    ),
    Case("xin chào", "greeting", cards=False),
    Case(
        "tối nay nhà 4 người ăn gì dưới 30 phút",
        "suggest",
        cards=True,
        check=_quick_dinner,
        absent=("Bấm vào món để xem công thức, hoặc bảo mình đổi món khác nhé!",),
    ),
    # --- Thêm câu hỏi đa dạng ---
    Case("làm sao để cá không bị tanh", "tip", cards=False, contains=("gừng",)),
    Case("chiên cá hay bị bắn dầu phải làm sao", "tip", cards=False, contains=("thấm",)),
    Case("nấu canh bị đục thì làm thế nào cho trong", "tip", cards=False, contains=("hớt bọt",)),
    Case("thịt bò xào bị dai quá", "tip", cards=False, contains=("ngang thớ",)),
    Case("nấu nước phở sao cho thơm", "tip", cards=False, contains=("hồi",)),
    Case("cơm bị sống phải làm sao", "tip", cards=False, contains=("nước sôi",)),
    Case("canh lỡ nêm mặn quá thì cứu thế nào", "tip", cards=False, contains=("nước",)),
    Case("thức ăn thừa để tủ lạnh được mấy ngày", "tip", contains=("3–4 ngày",)),
    Case("so sánh ẩm thực ba miền", "tip", cards=False, contains=("Miền Trung",)),
    Case("ai là tổng thống Mỹ", "off_topic", cards=False, contains=("ngoài phạm vi",)),
    Case("1 + 1 bằng mấy", "off_topic", cards=False),
    Case(
        "cách nấu phở bò",
        "recipe",
        cards=True,
        contains=("**Cách làm**",),
        check=_all_steps("pho-bo-ha-noi"),
    ),
    Case("cách làm bò bít tết", "unknown_dish", cards=False, contains=("chưa có trong kho",)),
    Case("món gì cho người đang giảm cân", "suggest", cards=True, check=_diet("weight")),
    Case("tôi bị gout nên ăn món gì", "suggest", cards=True, check=_diet("gout")),
    Case("người cao huyết áp nên ăn món gì", "suggest", cards=True, check=_diet("pressure")),
    Case(
        "lên thực đơn 3 ngày cho gia đình 4 người",
        "plan",
        cards=True,
        contains=("Ngày 1", "Ngày 3"),
        absent=("Ngày 4",),
    ),
    Case(
        "nhà còn ít cua đồng, nấu món gì ngon", "suggest", cards=True, check=_has_ingredient("cua")
    ),
    Case("gợi ý món có nấm cho bữa trưa", "suggest", cards=True, check=_has_ingredient("nam")),
    Case("món canh miền nam dễ nấu", "suggest", cards=True, absent=("có nấm",)),
    Case("gợi ý món chay dưới 30 phút", "suggest", cards=True),
    Case("kể chuyện cười đi", "off_topic", cards=False, absent=("ngoài phạm vi",)),
]


@pytest.fixture(scope="module")
def catalog_factory() -> Generator[sessionmaker[Session], None, None]:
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


def _ask(factory: sessionmaker[Session], message: str) -> tuple[Reply, engine.Intent]:
    with factory() as session:
        catalog = engine.load_catalog(session)
        draft = service._draft_reply(
            session,
            payload=ChatRequest(message=message),
            user=None,
            history=[],
            avoid=set(),
            files=[],
            attachment_text="",
            tone="friendly",
        )
        intent = engine.parse_intent(message, catalog)
    return draft.fallback, intent


@pytest.mark.parametrize("case", CASES, ids=[case.message for case in CASES])
def test_local_engine_answers(case: Case, catalog_factory: sessionmaker[Session]) -> None:
    random.seed(7)
    reply, intent = _ask(catalog_factory, case.message)
    with catalog_factory() as session:
        catalog = {entry.slug: entry for entry in engine.load_catalog(session)}
    assert reply["mode"] == "local"
    assert intent.kind == case.kind, (intent.kind, reply["content"])
    if case.cards is True:
        assert reply["recipes"], reply["content"]
    elif case.cards is False:
        assert reply["recipes"] == [], [card["name"] for card in reply["recipes"]]
    lowered = reply["content"].lower()
    for text in case.contains:
        assert text.lower() in lowered, (text, reply["content"])
    for text in case.absent:
        assert text.lower() not in lowered, (text, reply["content"])
    links = [action["to"] for action in reply["actions"]]
    for link in case.actions:
        assert link in links, links
    if case.check:
        case.check(reply, catalog)


def test_homographs_do_not_become_ingredients() -> None:
    assert engine.masked_norm("thủ đô của Pháp") == "thu do _ phap"
    assert engine.masked_norm("nấu cơm bị nhão") == "nau com _ nhao"
    assert engine.masked_norm("phở Nam") == "pho _"
    assert engine.masked_norm("canh cua, cà chua, bí đỏ") == "canh cua ca chua bi do"
    # Gõ không dấu thì không đoán được, giữ nguyên như trước.
    assert engine.masked_norm("canh cua ca chua") == "canh cua ca chua"
    for message in ("thủ đô của Pháp là gì", "nấu cơm bị nhão thì cứu sao", "phở lớn"):
        assert engine.parse_intent(message, []).include == [], message


def test_suggestion_closings_vary() -> None:
    catalog = [
        engine.RecipeEntry(
            slug=f"mon-{index}",
            name=f"Canh rau {index}",
            excerpt="",
            region="Bắc",
            category="Món canh",
            difficulty="Dễ",
            minutes=20,
            servings=4,
            image_path="",
            name_norm=f"canh rau {index}",
            text_norm=f"canh rau {index}",
            ingredient_text="rau",
            ingredients=("rau",),
            meal_types=(),
            methods=(),
            spicy=0,
        )
        for index in range(6)
    ]
    endings = {
        engine.reply("Gợi ý món canh", catalog, rng=random.Random(seed)).content.rsplit(".", 2)[-2]
        for seed in range(30)
    }
    assert len(endings) >= 3


def test_ai_prompt_routes_technique_diet_and_plan(
    catalog_factory: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(rag.knowledge, "query_embedding_paused", lambda: True)

    def draft(message: str) -> service._Draft:
        with catalog_factory() as session:
            return service._draft_reply(
                session,
                payload=ChatRequest(message=message),
                user=None,
                history=[],
                avoid=set(),
                files=[],
                attachment_text="",
                tone="friendly",
            )

    technique = draft("nấu cơm bị nhão thì cứu sao")
    assert technique.ai_args is not None and not technique.dishes
    assert "<meo_bep>" in technique.ai_args["knowledge"]
    assert "KHÔNG nhờ gợi ý món" in technique.ai_args["knowledge"]
    final = service._final_reply(technique, "Mở nắp, xới nhẹ cho thoát hơi nước.")
    assert final["recipes"] == []

    diet = draft("món gì tốt cho người tiểu đường")
    assert diet.ai_args is not None and "<che_do_an>" in diet.ai_args["knowledge"]
    assert diet.candidates and all(engine.diet_ok(e, "diabetes") for e in diet.candidates)

    plan = draft("gợi ý thực đơn 1 tuần tiết kiệm 500k cho 2 người")
    assert plan.ai_args is not None and "<thuc_don_nhieu_ngay>" in plan.ai_args["knowledge"]
    assert "500k" in plan.ai_args["knowledge"]
