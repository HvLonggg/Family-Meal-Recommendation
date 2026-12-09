"""Thẻ món gắn theo câu trả lời AI phải trỏ đúng món được nhắc."""

from app.modules.assistant import engine, service
from app.modules.recipes.search import normalize_search


def entry(slug: str, name: str) -> engine.RecipeEntry:
    return engine.RecipeEntry(
        slug=slug,
        name=name,
        excerpt="",
        region="Nam",
        category="Món mặn",
        difficulty="Dễ",
        minutes=30,
        servings=4,
        image_path="",
        name_norm=normalize_search(name),
        text_norm="",
        ingredient_text="",
        ingredients=(),
        meal_types=(),
        methods=(),
        spicy=0,
    )


CANH_CHUA = entry("canh-chua-ca", "Canh chua cá")
CANH_CHUA_LOC = entry("canh-chua-ca-loc-nam-bo", "Canh chua cá lóc Nam Bộ")
DAU_HU_KHO = entry("dau-hu-kho-nam-rom", "Đậu hũ kho nấm rơm")
DAU_HU_KHO_CHAY = entry("dau-hu-kho-nam-rom-chay", "Đậu hũ kho nấm rơm chay")
BE_THUI = entry("be-thui-cau-mong-quang-nam", "Bê thui Cầu Mống Quảng Nam")
BUN_BO = entry("bun-bo-hue", "Bún bò Huế")


def slugs(text: str, candidates: list[engine.RecipeEntry], catalog=None) -> list[str]:
    return [item.slug for item in service._mentioned(text, candidates, catalog)]


def test_longer_name_does_not_add_a_card_for_the_shorter_dish_inside_it() -> None:
    text = "Bạn thử **Canh chua cá lóc Nam Bộ** nhé, chua thanh và thơm rau om."
    assert slugs(text, [CANH_CHUA, CANH_CHUA_LOC]) == ["canh-chua-ca-loc-nam-bo"]

    text = "- **Đậu hũ kho nấm rơm chay**: đậm đà, hợp cơm nóng."
    assert slugs(text, [DAU_HU_KHO, DAU_HU_KHO_CHAY]) == ["dau-hu-kho-nam-rom-chay"]


def test_both_dishes_get_cards_when_both_are_named() -> None:
    text = "Có **Canh chua cá** nấu nhanh, hoặc **Canh chua cá lóc Nam Bộ** đậm vị miền Tây."
    assert slugs(text, [CANH_CHUA_LOC, CANH_CHUA]) == ["canh-chua-ca", "canh-chua-ca-loc-nam-bo"]


def test_shortened_bold_name_maps_to_the_single_matching_dish() -> None:
    text = "Cuối tuần lai rai **Bê thui Cầu Mống** là hết ý."
    assert slugs(text, [], [BE_THUI, BUN_BO]) == ["be-thui-cau-mong-quang-nam"]


def test_dish_named_outside_the_candidates_still_gets_a_card_from_the_catalog() -> None:
    text = "Sáng mai ăn **Bún bò Huế** cho ấm bụng."
    assert slugs(text, [CANH_CHUA], [CANH_CHUA, BUN_BO]) == ["bun-bo-hue"]


def test_name_inside_another_word_is_not_a_match() -> None:
    # "bún bò huế" không được khớp nhầm vào giữa một cụm từ khác.
    assert slugs("Món này hợp với cơm trắng.", [BUN_BO]) == []
