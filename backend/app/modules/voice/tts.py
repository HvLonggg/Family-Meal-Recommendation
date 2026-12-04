"""Giọng đọc thần kinh bằng Gemini TTS (REST generateContent), có bộ đệm, tự nghỉ khi hết hạn mức.

Chỉ gửi đúng câu cần đọc (do giao diện tạo ra từ công thức/câu trả lời), không gửi thông tin tài
khoản. Mọi lỗi phía Google đều quy về ``TtsUnavailableError`` để máy khách dùng giọng trình duyệt.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import logging
import re
import struct
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import status

from app.core.config import get_settings
from app.core.exceptions import DomainError

logger = logging.getLogger("bep_viet.voice")

GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
PCM_SAMPLE_RATE = 24_000
# Hết hạn mức theo ngày thì chờ lâu; theo phút thì chờ tới phút kế tiếp (hoặc lâu hơn nếu Google
# báo retryDelay), lặp lại liên tiếp thì lùi dần, tối đa một giờ.
MAX_COOLDOWN = 3600.0
DAILY_QUOTA_COOLDOWN = 3600.0
# Lỗi tạm thời (5xx, quá thời gian): nghỉ ngắn để không dồn request vào Google đang chập chờn.
TRANSIENT_COOLDOWN = 10.0
# Mọi model đều từ chối (cấu hình sai): nghỉ lâu để khỏi gọi Google vô ích mỗi câu.
REJECTED_COOLDOWN = 600.0

# Chỉ dẫn giọng: ở chế độ metadata nằm trong speech_metadata.style (không bị đọc thành tiếng);
# ở chế độ prompt là câu dẫn trước lời đọc theo cách các model TTS đời cũ hiểu.
STYLE_METADATA = {
    "warm": (
        "warm, natural and friendly, like a family member cooking at home; moderate, relaxed pace"
    ),
    "calm": "calm, clear and reassuring; slow, steady pace",
}
STYLE_PROMPT = {
    ("vi", "warm"): "Đọc ấm áp, tự nhiên như người nấu ăn trong gia đình, nhịp vừa phải:",
    ("vi", "calm"): "Đọc điềm tĩnh, rõ ràng, chậm rãi:",
    ("en", "warm"): "Say warmly and naturally, like a family member cooking at home:",
    ("en", "calm"): "Say calmly and clearly, at a slow, steady pace:",
}


class TtsUnavailableError(DomainError):
    code = "TTS_UNAVAILABLE"
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE


class TtsRateLimitError(DomainError):
    code = "TTS_RATE_LIMITED"
    status_code = status.HTTP_429_TOO_MANY_REQUESTS


@dataclass(frozen=True, slots=True)
class Audio:
    data: bytes
    content_type: str
    etag: str


# ---------------------------------------------------------------------------
# Bộ đệm LRU giới hạn theo dung lượng (bytes), khóa là ETag.
# ---------------------------------------------------------------------------
class AudioCache:
    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self._items: OrderedDict[str, Audio] = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()

    def get(self, key: str) -> Audio | None:
        with self._lock:
            item = self._items.get(key)
            if item is not None:
                self._items.move_to_end(key)
            return item

    def put(self, item: Audio) -> None:
        size = len(item.data)
        with self._lock:
            if size > self.max_bytes:
                return
            old = self._items.pop(item.etag, None)
            if old is not None:
                self._size -= len(old.data)
            self._items[item.etag] = item
            self._size += size
            while self._size > self.max_bytes and self._items:
                _, evicted = self._items.popitem(last=False)
                self._size -= len(evicted.data)

    @property
    def size(self) -> int:
        return self._size

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
            self._size = 0


_cache = AudioCache(30 * 1024 * 1024)


def cache() -> AudioCache:
    _cache.max_bytes = get_settings().tts_cache_mb * 1024 * 1024
    return _cache


# ---------------------------------------------------------------------------
# Trạng thái nghỉ sau khi Google báo hết hạn mức.
# ---------------------------------------------------------------------------
_state_lock = threading.Lock()
_cooldown_until = 0.0
_quota_strikes = 0
# Model không nhận speech_metadata (400): từ đó gửi lời đọc trơn, không chỉ dẫn giọng.
_metadata_rejected = False
# Model đã đọc được gần nhất (ưu tiên dùng lại); rỗng là chưa biết.
_working_model = ""


def reset_state() -> None:
    global _cooldown_until, _quota_strikes, _metadata_rejected, _working_model
    with _state_lock:
        _cooldown_until = 0.0
        _quota_strikes = 0
        _metadata_rejected = False
        _working_model = ""
    _cache.clear()


def cooling_down(now: float | None = None) -> bool:
    return (now if now is not None else time.monotonic()) < _cooldown_until


def _cool_down(seconds: float) -> None:
    global _cooldown_until
    with _state_lock:
        _cooldown_until = max(_cooldown_until, time.monotonic() + min(seconds, MAX_COOLDOWN))


def _retry_delay(response: httpx.Response) -> tuple[float, bool]:
    """Số giây Google bảo chờ (RetryInfo/Retry-After) và có phải hạn mức theo ngày không."""
    delay = 0.0
    header = response.headers.get("retry-after", "")
    if header.strip().isdigit():
        delay = float(header.strip())
    daily = False
    try:
        details = (response.json().get("error") or {}).get("details") or []
    except ValueError:
        details = []
    for item in details if isinstance(details, list) else []:
        if not isinstance(item, dict):
            continue
        match = re.fullmatch(r"(\d+(?:\.\d+)?)s", str(item.get("retryDelay") or ""))
        if match:
            delay = max(delay, float(match.group(1)))
        for violation in item.get("violations") or []:
            if isinstance(violation, dict) and "PerDay" in str(violation.get("quotaId") or ""):
                daily = True
    return delay, daily


def _on_quota_exhausted(response: httpx.Response) -> float:
    global _quota_strikes
    delay, daily = _retry_delay(response)
    with _state_lock:
        _quota_strikes += 1
        strikes = _quota_strikes
    until_next_minute = 60.0 - (time.time() % 60.0)
    backoff = 60.0 * 2 ** (strikes - 2) if strikes >= 2 else 0.0
    seconds = max(delay, until_next_minute, backoff, DAILY_QUOTA_COOLDOWN if daily else 0.0)
    _cool_down(seconds)
    return min(seconds, MAX_COOLDOWN)


# ---------------------------------------------------------------------------
# Cấu hình và khóa bộ đệm.
# ---------------------------------------------------------------------------
def _api_key() -> str:
    key = get_settings().gemini_api_key
    return key.get_secret_value().strip() if key is not None else ""


def configured() -> bool:
    return get_settings().tts_enabled and bool(_api_key())


def available() -> bool:
    return configured() and not cooling_down()


def ensure_available() -> None:
    if not configured():
        raise TtsUnavailableError("Chưa bật giọng đọc AI, dùng giọng của máy nhé.")
    if cooling_down():
        raise TtsUnavailableError("Giọng đọc AI đang tạm nghỉ, dùng giọng của máy nhé.")


def voice_for(language: str) -> str:
    settings = get_settings()
    return settings.gemini_tts_voice_en if language == "en" else settings.gemini_tts_voice_vi


def etag_for(text: str, *, language: str, style: str) -> str:
    settings = get_settings()
    material = "\n".join(
        [settings.gemini_tts_model, voice_for(language), style, language, text]
    ).encode("utf-8")
    return f'"{hashlib.sha256(material).hexdigest()}"'


def etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    candidates = {item.strip().removeprefix("W/") for item in header.split(",")}
    return "*" in candidates or etag in candidates


# ---------------------------------------------------------------------------
# Âm thanh.
# ---------------------------------------------------------------------------
def wav_from_pcm(pcm: bytes, *, sample_rate: int = PCM_SAMPLE_RATE, channels: int = 1) -> bytes:
    """Bọc PCM 16-bit little-endian vào header RIFF/WAVE 44 byte để trình duyệt phát được."""
    bits = 16
    byte_rate = sample_rate * channels * bits // 8
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(pcm),
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        channels * bits // 8,
        bits,
        b"data",
        len(pcm),
    )
    return header + pcm


def _audio_from(data: bytes, mime: str) -> tuple[bytes, str]:
    mime = mime.lower()
    if data[:4] == b"RIFF" or "wav" in mime:
        return data, "audio/wav"
    if "mpeg" in mime or "mp3" in mime:
        return data, "audio/mpeg"
    if "ogg" in mime or "opus" in mime:
        return data, "audio/ogg"
    # audio/L16;codec=pcm;rate=24000 (mặc định trước đây) hoặc không ghi rõ: PCM s16le.
    rate = re.search(r"rate=(\d+)", mime)
    return wav_from_pcm(data, sample_rate=int(rate.group(1)) if rate else PCM_SAMPLE_RATE), (
        "audio/wav"
    )


def _extract_audio(payload: dict[str, Any]) -> tuple[bytes, str] | None:
    for candidate in payload.get("candidates") or []:
        for part in (candidate.get("content") or {}).get("parts") or []:
            inline = part.get("inlineData") or part.get("inline_data")
            if not isinstance(inline, dict) or not inline.get("data"):
                continue
            mime = str(inline.get("mimeType") or inline.get("mime_type") or "")
            try:
                raw = base64.b64decode(inline["data"], validate=False)
            except (binascii.Error, ValueError, TypeError):
                return None
            return _audio_from(raw, mime) if raw else None
    return None


def _body(text: str, *, language: str, style: str, style_mode: str) -> dict[str, Any]:
    part: dict[str, Any] = {"text": text}
    if style_mode == "metadata":
        part["speech_metadata"] = {"style": STYLE_METADATA[style]}
    elif style_mode == "prompt":
        part["text"] = f"{STYLE_PROMPT[(language, style)]} {text}"
    return {
        "contents": [{"role": "user", "parts": [part]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_for(language)}}
            },
        },
    }


def _models() -> list[str]:
    settings = get_settings()
    ordered = [_working_model, settings.gemini_tts_model, *settings.gemini_tts_fallback_models]
    return list(dict.fromkeys(m for m in ordered if m))


def _google_error(response: httpx.Response) -> str:
    """Thông điệp lỗi của Google (ngắn, không chứa key) để ghi log chẩn đoán."""
    try:
        error = response.json().get("error") or {}
        return f"{error.get('status', '')}: {str(error.get('message', ''))[:200]}"
    except (ValueError, AttributeError):
        return response.text[:200]


def _request(
    text: str, *, language: str, style: str, style_mode: str, model: str = ""
) -> httpx.Response:
    settings = get_settings()
    try:
        return httpx.post(
            GEMINI_TTS_URL.format(model=model or settings.gemini_tts_model),
            headers={"x-goog-api-key": _api_key()},
            json=_body(text, language=language, style=style, style_mode=style_mode),
            timeout=settings.tts_timeout_seconds,
        )
    except httpx.TimeoutException as exc:
        logger.warning("Gemini TTS quá thời gian chờ.")
        _cool_down(TRANSIENT_COOLDOWN)
        raise TtsUnavailableError("Giọng đọc đang bận, dùng giọng của máy nhé.") from exc
    except httpx.HTTPError as exc:
        logger.warning("Không kết nối được Gemini TTS (%s).", type(exc).__name__)
        raise TtsUnavailableError("Giọng đọc đang bận, dùng giọng của máy nhé.") from exc


def _request_any_model(text: str, *, language: str, style: str, style_mode: str) -> httpx.Response:
    """Thử lần lượt model chính rồi model dự phòng khi Google từ chối (400/403/404)."""
    global _metadata_rejected, _working_model
    response: httpx.Response | None = None
    for model in _models():
        mode = style_mode
        response = _request(text, language=language, style=style, style_mode=mode, model=model)
        if response.status_code == 400 and mode == "metadata":
            # Model chưa nhận speech_metadata: thử đọc trơn; được thì nhớ cho lần sau.
            response = _request(
                text, language=language, style=style, style_mode="none", model=model
            )
            if response.status_code == 200:
                logger.warning(
                    "Gemini TTS không nhận speech_metadata; đọc không kèm chỉ dẫn giọng."
                )
                _metadata_rejected = True
        if response.status_code in (400, 403, 404):
            logger.warning(
                "Gemini TTS model %s từ chối (%s) %s",
                model,
                response.status_code,
                _google_error(response),
            )
            continue
        if response.status_code == 200 and model != _working_model:
            with _state_lock:
                _working_model = model
        return response
    assert response is not None
    return response


def synthesize(text: str, *, language: str, style: str) -> Audio:
    """Gọi Gemini TTS; ném ``TtsUnavailableError`` khi không có key, đang nghỉ hoặc Google lỗi."""
    global _quota_strikes
    ensure_available()
    etag = etag_for(text, language=language, style=style)
    style_mode = get_settings().gemini_tts_style_mode
    if style_mode == "metadata" and _metadata_rejected:
        style_mode = "none"
    response = _request_any_model(text, language=language, style=style, style_mode=style_mode)
    if response.status_code == 429:
        seconds = _on_quota_exhausted(response)
        logger.warning("Gemini TTS hết hạn mức; tạm nghỉ %.0f giây.", seconds)
        raise TtsUnavailableError("Giọng đọc AI đang tạm nghỉ, dùng giọng của máy nhé.")
    if response.status_code >= 500:
        logger.warning("Gemini TTS lỗi %s.", response.status_code)
        _cool_down(TRANSIENT_COOLDOWN)
        raise TtsUnavailableError("Giọng đọc đang bận, dùng giọng của máy nhé.")
    if response.status_code != 200:
        # 400/403/404: key, model hoặc giọng chưa đúng (hoặc gói không hỗ trợ TTS).
        logger.warning(
            "Gemini TTS từ chối yêu cầu (%s) %s", response.status_code, _google_error(response)
        )
        _cool_down(REJECTED_COOLDOWN)
        raise TtsUnavailableError("Giọng đọc AI chưa sẵn sàng, dùng giọng của máy nhé.")
    try:
        audio = _extract_audio(response.json())
    except (ValueError, TypeError, AttributeError):
        audio = None
    if audio is None:
        logger.warning("Gemini TTS không trả về âm thanh.")
        raise TtsUnavailableError("Giọng đọc AI chưa sẵn sàng, dùng giọng của máy nhé.")
    with _state_lock:
        _quota_strikes = 0
    data, content_type = audio
    return Audio(data=data, content_type=content_type, etag=etag)
