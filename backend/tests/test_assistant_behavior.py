"""Chú Rồng: chỉ gợi ý món khi được nhờ, nhắc kiêng/dị ứng khi liên quan, câu ngoài phạm vi,
tra nguồn web cho món ngoài kho và tự ghi nhớ điều người dùng kể."""

from collections.abc import Generator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from app.modules.assistant import ai, engine, memory, service
from tests import test_assistant
from tests.helpers import register_and_login


@pytest.fixture(autouse=True)
def fresh_state() -> Generator[None, None, None]:
    engine.reset_catalog_cache()
    service.reset_rate_limits()
    ai.reset_model_pauses()
    yield
    engine.reset_catalog_cache()
    service.reset_rate_limits()


def _ask(client: TestClient, message: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
    response = client.post(
        "/api/v1/assistant/chat", headers=headers or {}, json={"message": message}
    )
    assert response.status_code == 200, response.text
    return dict(response.json()["reply"])


def _fake_ai(monkeypatch: pytest.MonkeyPatch, text: str | None) -> dict[str, Any]:
    seen: dict[str, Any] = {}

    def fake_generate(**kwargs: Any) -> str | None:
        seen.clear()
        seen.update(kwargs)
        return text

    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(ai, "generate_reply", fake_generate)
    return seen


def test_intent_gating_of_dish_suggestions() -> None:
    def wants(message: str) -> bool:
        intent = engine.parse_intent(message, [])
        return service._wants_dishes(message, intent, has_files=False)

    for message in ("Tối nay ăn gì?", "Gợi ý món canh", "Tìm món gà", "Món chay dưới 30 phút"):
        assert wants(message), message
    for message in ("Luộc trứng bao lâu thì chín?", "Bạn khỏe không?", "Cảm ơn nhé"):
        assert not wants(message), message


def test_technique_question_gets_no_dish_cards(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_assistant.seed(database_session_factory)
    seen = _fake_ai(
        monkeypatch, "Trứng luộc 7–8 phút là lòng đỏ chín vừa, dùng cho **Canh chua cá**."
    )
    reply = _ask(client, "Luộc trứng bao lâu thì chín?")
    assert reply["mode"] == "ai" and reply["recipes"] == []
    assert "KHÔNG nhờ gợi ý món" in seen["knowledge"]

    seen = _fake_ai(monkeypatch, "Tối nay thử **Canh chua cá** nhé.")
    asked = _ask(client, "Tối nay ăn gì?")
    assert [card["slug"] for card in asked["recipes"]] == ["canh-chua-ca"]
    assert "KHÔNG nhờ gợi ý món" not in seen["knowledge"]


def test_restriction_is_only_mentioned_when_relevant(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_assistant.seed(database_session_factory)
    headers = register_and_login(client, "fish@example.com")
    saved = client.put("/api/v1/account/preferences", headers=headers, json={"allergies": "cá"})
    assert saved.status_code == 200, saved.text

    monkeypatch.setattr(ai, "ai_enabled", lambda: False)
    plain = _ask(client, "Tối nay ăn gì?", headers)
    assert plain["recipes"] and "canh-chua-ca" not in {c["slug"] for c in plain["recipes"]}
    assert "không ăn" not in plain["content"] and "dị ứng" not in plain["content"]
    # Hỏi đúng món có cá: nhắc ngắn và đưa món thay.
    asked = _ask(client, "Cách nấu canh chua cá", headers)
    assert "không ăn được" in asked["content"]
    assert len(asked["recipes"]) == 2

    seen = _fake_ai(monkeypatch, "Tối nay thử **Gà kho gừng** nhé.")
    _ask(client, "Tối nay ăn gì?", headers)
    assert "KHÔNG nhắc" in seen["knowledge"]
    assert "nhắc ngắn gọn ràng buộc" not in seen["memories"]
    _ask(client, "Cách nấu canh chua cá", headers)
    assert "thứ người dùng không ăn được" in seen["knowledge"]


def test_off_topic_fallback_is_polite_without_dishes(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_assistant.seed(database_session_factory)
    question = "Giá cổ phiếu công ty điện lực tuần sau tăng hay giảm vậy bạn"
    monkeypatch.setattr(ai, "ai_enabled", lambda: False)
    local = _ask(client, question)
    assert "ngoài phạm vi của mình" in local["content"] and local["recipes"] == []

    # AI im lặng (lỗi/quá tải): vẫn đáp lịch sự, không ép gợi ý món.
    _fake_ai(monkeypatch, None)
    silent = _ask(client, question)
    assert silent["mode"] == "local"
    assert "ngoài phạm vi của mình" in silent["content"] and silent["recipes"] == []


def test_off_catalog_recipe_uses_web_grounding(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_assistant.seed(database_session_factory)
    seen: dict[str, Any] = {}

    def fake_generate(**kwargs: Any) -> str:
        seen.update(kwargs)
        kwargs["web_sources"].append(
            {"title": "example.com", "url": "https://example.com/bun-thang", "kind": "web"}
        )
        return "Bún thang: luộc gà, tráng trứng mỏng, chan nước dùng. Nguồn: example.com"

    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(ai, "generate_reply", fake_generate)
    reply = _ask(client, "Cách nấu bún thang Hà Nội")
    assert seen["grounded"] is True
    assert "<mon_ngoai_kho>" in seen["knowledge"]
    assert {"title": "example.com", "url": "https://example.com/bun-thang", "kind": "web"} in (
        reply["sources"]
    )

    _ask(client, "Cách nấu canh chua cá")
    assert seen["grounded"] is False


class _Response:
    def __init__(self, status_code: int, data: dict[str, Any] | None = None) -> None:
        self.status_code = status_code
        self._data = data or {}

    def json(self) -> dict[str, Any]:
        return self._data


def test_gemini_grounding_tool_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "gemini_fallback_models", [])
    bodies: list[dict[str, Any]] = []
    grounded_answer = {
        "candidates": [
            {
                "content": {"parts": [{"text": "Cách làm tham khảo."}]},
                "finishReason": "STOP",
                "groundingMetadata": {
                    "groundingChunks": [
                        {"web": {"uri": "https://example.com/a", "title": "example.com"}},
                        {"web": {"uri": "http://insecure.example", "title": "bad"}},
                    ]
                },
            }
        ]
    }

    def post(url: str, **kwargs: Any) -> _Response:
        bodies.append(kwargs["json"])
        if "tools" in kwargs["json"] and fail_grounding:
            return _Response(400)
        return _Response(200, grounded_answer)

    monkeypatch.setattr(httpx, "post", post)
    args: dict[str, Any] = {
        "message": "Cách nấu bún thang",
        "history": [],
        "candidates": [],
        "attachments": [],
        "language": "vi",
        "knowledge": "",
        "memories": "",
        "persona": "",
        "moment": "",
    }
    fail_grounding = False
    sink: list[dict[str, str]] = []
    assert ai._gemini_reply(**args, grounded=True, web_sources=sink) == "Cách làm tham khảo."
    assert bodies[-1]["tools"] == [{"google_search": {}}]
    assert sink == [{"title": "example.com", "url": "https://example.com/a", "kind": "web"}]

    # Model/gói không hỗ trợ tra cứu: hỏi lại không kèm Google Search.
    fail_grounding = True
    bodies.clear()
    assert ai._gemini_reply(**args, grounded=True, web_sources=[]) == "Cách làm tham khảo."
    assert "tools" in bodies[0] and "tools" not in bodies[1]


def test_implicit_facts_only_take_statements() -> None:
    assert memory.implicit_facts("Tôi không ăn bề bề nhé") == ["Tôi không ăn bề bề"]
    assert memory.implicit_facts("Nhà mình có trẻ nhỏ, tối nay ăn gì?") == ["Nhà mình có trẻ nhỏ"]
    assert memory.implicit_facts("Tôi thích ăn cay. Gợi ý món gà") == ["Tôi thích ăn cay"]
    for question in ("Tôi ăn chay được không?", "Tối nay ăn gì?", "Tôi không ăn sáng"):
        assert memory.implicit_facts(question) == [], question


def test_member_facts_are_remembered_across_sessions(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_assistant.seed(database_session_factory)
    headers = register_and_login(client, "remember@example.com")
    monkeypatch.setattr(ai, "ai_enabled", lambda: False)
    _ask(client, "Tôi không ăn bề bề nhé, tối nay ăn gì?", headers)
    _ask(client, "Tôi thích ăn cay", headers)
    _ask(client, "Tôi không thích ăn cay", headers)
    stored = client.get("/api/v1/assistant/memories", headers=headers).json()["data"]
    contents = [item["content"] for item in stored]
    # Ý mới mâu thuẫn ý cũ thì thay thế.
    assert contents == ["Tôi không ăn bề bề", "Tôi không thích ăn cay"]

    # Phiên mới (không có lịch sử): ghi nhớ vẫn đi kèm prompt, và chỉ nhắc khi hỏi đúng món.
    seen = _fake_ai(monkeypatch, "Tối nay thử **Gà kho gừng** nhé.")
    _ask(client, "Tối nay ăn gì?", headers)
    assert "bề bề" in seen["memories"] and "KHÔNG nhắc" in seen["knowledge"]
    _ask(client, "Cách làm bề bề rang muối", headers)
    assert "bề bề — thứ người dùng không ăn được" in seen["knowledge"]

    # Khách: không lưu gì phía máy chủ; người khác không thấy ghi nhớ này.
    monkeypatch.setattr(ai, "ai_enabled", lambda: False)
    _ask(client, "Tôi không ăn hành")
    other = register_and_login(client, "other@example.com")
    assert client.get("/api/v1/assistant/memories", headers=other).json()["data"] == []
