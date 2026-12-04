"""Giọng đọc thần kinh (/voice) và chế độ trả lời bằng giọng nói của Chú Rồng."""

from __future__ import annotations

import base64
import json
import re
import struct
from collections.abc import Generator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.modules.assistant import ai, engine, service, spoken
from app.modules.recipes.search import normalize_search
from app.modules.voice import router as voice_router
from app.modules.voice import tts
from tests.assistant_catalog import SNAPSHOT, load_snapshot

STATUS = "/api/v1/voice/status"
TTS = "/api/v1/voice/tts"
CHAT = "/api/v1/assistant/chat"
STREAM = "/api/v1/assistant/chat/stream"
PCM = b"\x01\x00\x02\x00" * 240
RECIPE = "canh-chua-ca-loc-nam-bo"
# 6 bước sơ chế (0-5) rồi 3 bước nấu; bước 7 = "Thả cá vào nước đang sôi, ... 10–15 phút".
COOK_STEP = 7


@pytest.fixture(autouse=True)
def fresh_voice_state() -> Generator[None, None, None]:
    tts.reset_state()
    voice_router.TTS_PER_IP.reset()
    engine.reset_catalog_cache()
    service.reset_rate_limits()
    yield
    tts.reset_state()
    voice_router.TTS_PER_IP.reset()
    engine.reset_catalog_cache()


@pytest.fixture
def gemini_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BEP_VIET_GEMINI_API_KEY", "test-key")
    get_settings.cache_clear()


class FakeGemini:
    """Thay httpx.post của module TTS: ghi lại request, trả lần lượt các phản hồi đã định."""

    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    def __call__(self, url: str, **kwargs: Any) -> httpx.Response:
        self.calls.append({"url": url, **kwargs})
        if len(self.responses) > 1:
            return self.responses.pop(0)
        return self.responses[0]


def audio_response(
    mime: str = "audio/L16;codec=pcm;rate=24000", data: bytes = PCM
) -> httpx.Response:
    body = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {"inlineData": {"mimeType": mime, "data": base64.b64encode(data).decode()}}
                    ]
                }
            }
        ]
    }
    return httpx.Response(200, json=body)


def quota_response() -> httpx.Response:
    return httpx.Response(
        429,
        json={
            "error": {
                "code": 429,
                "status": "RESOURCE_EXHAUSTED",
                "details": [
                    {
                        "@type": "type.googleapis.com/google.rpc.RetryInfo",
                        "retryDelay": "30s",
                    }
                ],
            }
        },
    )


def use_fake(monkeypatch: pytest.MonkeyPatch, fake: FakeGemini) -> FakeGemini:
    monkeypatch.setattr(tts.httpx, "post", fake)
    return fake


# ---------------------------------------------------------------------------
# /voice/status
# ---------------------------------------------------------------------------
def test_status_is_unavailable_without_a_key(client: TestClient) -> None:
    response = client.get(STATUS)
    assert response.status_code == 200
    assert response.json() == {
        "tts": "unavailable",
        "voices": {"vi": "Sulafat", "en": "Achird"},
        "max_chars": 400,
    }


def test_status_is_neural_with_a_key(client: TestClient, gemini_key: None) -> None:
    assert client.get(STATUS).json()["tts"] == "neural"


# ---------------------------------------------------------------------------
# /voice/tts
# ---------------------------------------------------------------------------
def test_tts_returns_wav_with_etag_and_serves_repeats_from_cache(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = use_fake(monkeypatch, FakeGemini(audio_response()))
    payload = {"text": "  Thả cá vào nồi   nước đang sôi.  ", "language": "vi"}
    response = client.post(TTS, json=payload)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "audio/wav"
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    body = response.content
    riff, size, wave = struct.unpack("<4sI4s", body[:12])
    assert (riff, wave, size) == (b"RIFF", b"WAVE", len(body) - 8)
    assert struct.unpack("<I", body[24:28])[0] == 24_000
    assert body[44:] == PCM
    etag = response.headers["etag"]
    assert re.fullmatch(r'"[0-9a-f]{64}"', etag)

    # Request gửi Google đúng dạng: chỉ lời đọc (đã chuẩn hóa), chỉ dẫn giọng nằm riêng.
    sent = fake.calls[0]["json"]
    part = sent["contents"][0]["parts"][0]
    assert part["text"] == "Thả cá vào nồi nước đang sôi."
    assert "warm" in part["speech_metadata"]["style"]
    assert sent["generationConfig"]["responseModalities"] == ["AUDIO"]
    voice = sent["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]
    assert voice == {"voiceName": "Sulafat"}
    assert "gemini-3.8-flash-lite-tts" in fake.calls[0]["url"]
    assert fake.calls[0]["timeout"] == 12

    # Cùng câu (khác khoảng trắng): lấy từ bộ đệm, không gọi Google lần nữa.
    again = client.post(TTS, json={"text": "Thả cá vào nồi nước đang sôi."})
    assert again.status_code == 200 and again.content == body
    assert again.headers["etag"] == etag
    assert len(fake.calls) == 1

    # Trình duyệt đã có bản ghi: 304, không cần cả bộ đệm lẫn Google.
    tts.cache().clear()
    cached = client.post(TTS, json=payload, headers={"If-None-Match": etag})
    assert cached.status_code == 304
    assert cached.headers["etag"] == etag
    assert len(fake.calls) == 1

    # Kiểu giọng khác là bản ghi khác.
    calm = client.post(TTS, json={**payload, "style": "calm"})
    assert calm.headers["etag"] != etag


def test_tts_keeps_public_caching_for_signed_in_browsers(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    use_fake(monkeypatch, FakeGemini(audio_response()))
    response = client.post(
        TTS, json={"text": "Xin chào"}, headers={"Authorization": "Bearer something"}
    )
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_tts_passes_through_wav_from_google(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    wav = tts.wav_from_pcm(PCM)
    use_fake(monkeypatch, FakeGemini(audio_response("audio/wav", wav)))
    response = client.post(TTS, json={"text": "Hello there", "language": "en"})
    assert response.status_code == 200
    assert response.content == wav


def test_tts_without_key_is_unavailable(client: TestClient) -> None:
    response = client.post(TTS, json={"text": "Xin chào"})
    assert response.status_code == 503
    data = response.json()
    assert data["code"] == "TTS_UNAVAILABLE"
    assert set(data) == {"code", "message", "field_errors", "trace_id"}


def test_tts_quota_exhaustion_starts_a_cooldown(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = use_fake(monkeypatch, FakeGemini(quota_response()))
    first = client.post(TTS, json={"text": "Câu một"})
    assert first.status_code == 503 and first.json()["code"] == "TTS_UNAVAILABLE"
    assert tts.cooling_down()
    assert client.get(STATUS).json()["tts"] == "unavailable"

    # Trong lúc nghỉ: trả lời ngay, không gọi Google.
    second = client.post(TTS, json={"text": "Câu hai"})
    assert second.status_code == 503
    assert len(fake.calls) == 1


def test_tts_upstream_errors_are_unavailable(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(url: str, **_: Any) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=httpx.Request("POST", url))

    monkeypatch.setattr(tts.httpx, "post", boom)
    response = client.post(TTS, json={"text": "Câu chậm"})
    assert response.status_code == 503 and response.json()["code"] == "TTS_UNAVAILABLE"

    tts.reset_state()
    use_fake(monkeypatch, FakeGemini(httpx.Response(200, json={"candidates": []})))
    empty = client.post(TTS, json={"text": "Không có âm thanh"})
    assert empty.status_code == 503


def test_tts_retries_without_style_when_metadata_is_rejected(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = use_fake(
        monkeypatch, FakeGemini(httpx.Response(400, json={"error": {}}), audio_response())
    )
    assert client.post(TTS, json={"text": "Đảo đều tay"}).status_code == 200
    assert "speech_metadata" in fake.calls[0]["json"]["contents"][0]["parts"][0]
    assert "speech_metadata" not in fake.calls[1]["json"]["contents"][0]["parts"][0]


def test_tts_validates_input(client: TestClient, gemini_key: None) -> None:
    too_long = client.post(TTS, json={"text": "a" * 401})
    assert too_long.status_code == 422
    assert too_long.json()["field_errors"]["text"]
    assert client.post(TTS, json={"text": ""}).status_code == 422
    assert client.post(TTS, json={"text": "   "}).status_code == 422
    assert client.post(TTS, json={"text": "Hi", "language": "fr"}).status_code == 422
    assert client.post(TTS, json={"text": "Hi", "style": "angry"}).status_code == 422


def test_tts_rate_limit_per_ip(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    use_fake(monkeypatch, FakeGemini(audio_response()))
    limit = get_settings().tts_per_ip_per_minute
    for index in range(limit):
        assert client.post(TTS, json={"text": f"Câu số {index}"}).status_code == 200
    limited = client.post(TTS, json={"text": "Một câu mới"})
    assert limited.status_code == 429
    assert limited.json()["code"] == "TTS_RATE_LIMITED"
    assert limited.headers["retry-after"]
    # Câu đã có trong bộ đệm vẫn phát được.
    assert client.post(TTS, json={"text": "Câu số 0"}).status_code == 200


def test_audio_cache_is_bounded_by_bytes() -> None:
    store = tts.AudioCache(max_bytes=10)
    store.put(tts.Audio(data=b"12345", content_type="audio/wav", etag="a"))
    store.put(tts.Audio(data=b"12345", content_type="audio/wav", etag="b"))
    assert store.get("a") is not None  # "a" vừa dùng nên "b" là cũ nhất
    store.put(tts.Audio(data=b"123", content_type="audio/wav", etag="c"))
    assert store.get("b") is None and store.get("a") and store.get("c")
    assert store.size <= 10
    store.put(tts.Audio(data=b"x" * 11, content_type="audio/wav", etag="huge"))
    assert store.get("huge") is None


# ---------------------------------------------------------------------------
# Chú Rồng ở chế độ giọng nói.
# ---------------------------------------------------------------------------
def seed_recipe(factory: sessionmaker[Session], tmp_path: Path, slug: str = RECIPE) -> None:
    items = json.loads(SNAPSHOT.read_text(encoding="utf-8"))["data"]
    one = tmp_path / "catalog.json"
    one.write_text(
        json.dumps({"data": [item for item in items if item["slug"] == slug]}, ensure_ascii=False),
        encoding="utf-8",
    )
    with factory() as session:
        assert load_snapshot(session, one) == 1


def ask(client: TestClient, message: str, **extra: Any) -> str:
    response = client.post(CHAT, json={"message": message, **extra})
    assert response.status_code == 200, response.text
    return str(response.json()["reply"]["content"])


def assert_spoken(text: str, max_words: int = spoken.MAX_WORDS) -> None:
    assert text.strip()
    assert len(text.split()) <= max_words, text
    for mark in ("**", "__", "`", "#", "|", "http", "[", "]"):
        assert mark not in text, (mark, text)
    assert not re.search(r"^\s*([-*•]|\d+[.)])\s", text, re.MULTILINE), text
    assert "\n" not in text


def test_voice_mode_reply_is_short_plain_speech_in_local_mode(
    client: TestClient, database_session_factory: sessionmaker[Session], tmp_path: Path
) -> None:
    seed_recipe(database_session_factory, tmp_path)
    text_reply = ask(client, "Cách làm canh chua cá lóc")
    assert "\n" in text_reply or "**" in text_reply  # chế độ chữ vẫn định dạng như cũ
    voice_reply = ask(client, "Cách làm canh chua cá lóc", mode="voice")
    assert_spoken(voice_reply)
    assert len(voice_reply.split()) < len(text_reply.split())


def test_voice_context_grounds_answers_in_the_recipe(
    client: TestClient, database_session_factory: sessionmaker[Session], tmp_path: Path
) -> None:
    seed_recipe(database_session_factory, tmp_path)
    context = {"recipe_slug": RECIPE, "step_index": COOK_STEP}

    def say(message: str) -> str:
        reply = ask(client, message, mode="voice", context=context)
        assert_spoken(reply)
        return normalize_search(reply)

    assert "tha ca vao nuoc dang soi" in say("Bước này làm gì?")
    assert "dua" in say("Làm gì tiếp theo?")
    assert "10 den 15 phut" in say("Còn bao lâu nữa?")
    assert "muoi" in say("Thay nước mắm bằng gì?")
    assert "giam lua" in say("Lửa to hay nhỏ?")
    assert "35 gam" in say("Cần bao nhiêu me vắt?")


def test_context_is_ignored_for_unknown_recipes(client: TestClient) -> None:
    reply = ask(client, "xin chào", mode="voice", context={"recipe_slug": "khong-co-mon-nay"})
    assert_spoken(reply)
    bad = client.post(CHAT, json={"message": "hi", "context": {"recipe_slug": "../x"}})
    assert bad.status_code == 422
    assert client.post(CHAT, json={"message": "hi", "mode": "shout"}).status_code == 422


def test_ai_voice_mode_gets_spoken_instructions_and_recipe_context(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seed_recipe(database_session_factory, tmp_path)
    seen: list[dict[str, Any]] = []

    def fake_generate(**kwargs: Any) -> str:
        seen.append(kwargs)
        return "**Giảm lửa** nhỏ nhé [1]:\n- Nấu 10-15 phút.\n- Hớt bọt. 🔥 Xem https://x.y"

    monkeypatch.setattr(ai, "ai_enabled", lambda: True)
    monkeypatch.setattr(ai, "generate_reply", fake_generate)

    plain = client.post(CHAT, json={"message": "Lửa thế nào?"}).json()
    as_text = client.post(CHAT, json={"message": "Lửa thế nào?", "mode": "text"}).json()
    voiced = client.post(
        CHAT,
        json={
            "message": "Lửa thế nào?",
            "mode": "voice",
            "context": {"recipe_slug": RECIPE, "step_index": COOK_STEP},
        },
    ).json()

    # Không gửi mode: y hệt mode=text, không có chỉ dẫn giọng nói hay bối cảnh nấu.
    assert seen[0]["persona"] == seen[1]["persona"]
    assert seen[0]["knowledge"] == seen[1]["knowledge"]
    assert "che_do_giong_noi" not in seen[0]["persona"]
    assert "<dang_nau" not in seen[0]["knowledge"]
    assert plain["reply"]["content"] == as_text["reply"]["content"]
    assert "**Giảm lửa**" in plain["reply"]["content"]

    assert "<che_do_giong_noi>" in seen[2]["persona"]
    block = seen[2]["knowledge"]
    assert "<dang_nau mon=" in block
    assert "Thả cá vào nước đang sôi" in block and "← ĐANG LÀM" in block
    content = voiced["reply"]["content"]
    assert_spoken(content)
    assert "10 đến 15 phút" in content and voiced["reply"]["mode"] == "ai"


def test_voice_mode_streaming_done_event_is_spoken(
    client: TestClient, database_session_factory: sessionmaker[Session], tmp_path: Path
) -> None:
    seed_recipe(database_session_factory, tmp_path)
    with client.stream(
        "POST",
        STREAM,
        json={
            "message": "Bước này làm gì?",
            "mode": "voice",
            "context": {"recipe_slug": RECIPE, "step_index": COOK_STEP},
        },
    ) as response:
        assert response.status_code == 200
        raw = "".join(response.iter_text())
    done = next(
        json.loads(block.split("data: ", 1)[1])
        for block in raw.split("\n\n")
        if block.startswith("event: done")
    )
    content = done["reply"]["content"]
    assert_spoken(content)
    assert "tha ca" in normalize_search(content)


def test_spoken_text_cleanup() -> None:
    text = (
        "Làm thế này nhé 😊:\n- **Bước 1:** Ngâm me với 200g nước ấm 10–15 phút [2].\n"
        "- Nướng 180°C, thêm 1/2 tsp muối.\nCâu ba. Câu bốn."
    )
    result = spoken.to_speech(text, "vi")
    assert_spoken(result)
    assert "200 gam" in result and "10 đến 15 phút" in result
    assert result.startswith("Làm thế này nhé.")
    full = spoken.to_speech(text, "vi", message="đọc tất cả các bước")
    assert "180 độ C" in full and "nửa thìa cà phê" in full
    english = spoken.to_speech("- Add **2 tbsp** fish sauce, simmer 5-7 minutes.", "en")
    assert english == "Add 2 tablespoons fish sauce, simmer 5 to 7 minutes."


def test_tts_falls_back_to_next_model_when_primary_is_rejected(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    not_found = httpx.Response(404, json={"error": {"status": "NOT_FOUND", "message": "no model"}})
    fake = use_fake(monkeypatch, FakeGemini(not_found, audio_response()))
    response = client.post(TTS, json={"text": "Bước một, rửa sạch cá."})
    assert response.status_code == 200
    assert response.content[:4] == b"RIFF"
    assert "gemini-3.8-flash-lite-tts" in fake.calls[0]["url"]
    assert "gemini-3.8-flash-tts" in fake.calls[1]["url"]

    # Model đọc được được nhớ: câu sau gọi thẳng model đó.
    fake.calls.clear()
    client.post(TTS, json={"text": "Bước hai, phi thơm hành."})
    assert len(fake.calls) == 1
    assert "gemini-3.8-flash-tts" in fake.calls[0]["url"]


def test_tts_cools_down_when_every_model_is_rejected(
    client: TestClient, gemini_key: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = use_fake(monkeypatch, FakeGemini(httpx.Response(403, json={"error": {}})))
    assert client.post(TTS, json={"text": "Xin chào."}).json()["code"] == "TTS_UNAVAILABLE"
    assert len(fake.calls) == 3
    assert client.get(STATUS).json()["tts"] == "unavailable"
