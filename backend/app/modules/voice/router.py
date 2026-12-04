from fastapi import APIRouter, Request, Response

from app.core.config import get_settings
from app.core.exceptions import DomainError
from app.core.net import client_ip
from app.core.rate_limit import SlidingWindowLimiter
from app.modules.auth.security import token_digest
from app.modules.voice import tts
from app.modules.voice.schemas import TtsRequest, VoiceStatus

router = APIRouter(prefix="/voice")

# Chỉ lượt phải gọi Google mới bị tính; phát lại câu đã có (304/bộ đệm) thì không.
TTS_PER_IP = SlidingWindowLimiter(limit=20, window_seconds=60)
# Bản ghi âm phụ thuộc hoàn toàn vào nội dung (ETag = băm của model, giọng, kiểu, ngôn ngữ,
# lời đọc) nên được giữ lâu và dùng chung cho mọi người.
AUDIO_CACHE_CONTROL = "public, max-age=31536000, immutable"


class TtsTextTooLongError(DomainError):
    code = "VALIDATION_ERROR"
    status_code = 422


@router.get("/status", response_model=VoiceStatus, summary="Neural voice availability")
def voice_status() -> VoiceStatus:
    settings = get_settings()
    return VoiceStatus(
        tts="neural" if tts.available() else "unavailable",
        voices={"vi": settings.gemini_tts_voice_vi, "en": settings.gemini_tts_voice_en},
        max_chars=settings.tts_max_chars,
    )


def _audio_headers(etag: str) -> dict[str, str]:
    return {"ETag": etag, "Cache-Control": AUDIO_CACHE_CONTROL}


@router.post(
    "/tts",
    summary="Speak a short text with the neural voice",
    response_class=Response,
    responses={
        200: {"content": {"audio/wav": {}}, "description": "Audio bytes"},
        304: {"description": "Not modified (If-None-Match)"},
        422: {"description": "Invalid input"},
        429: {"description": "TTS_RATE_LIMITED"},
        503: {"description": "TTS_UNAVAILABLE: use the browser voice"},
    },
)
def speak(payload: TtsRequest, request: Request) -> Response:
    settings = get_settings()
    if len(payload.text) > settings.tts_max_chars:
        raise TtsTextTooLongError(
            "Câu cần đọc quá dài.",
            field_errors={"text": [f"Tối đa {settings.tts_max_chars} ký tự."]},
        )
    etag = tts.etag_for(payload.text, language=payload.language, style=payload.style)
    if tts.etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=_audio_headers(etag))
    store = tts.cache()
    cached = store.get(etag)
    if cached is None:
        # Không có key/đang nghỉ: báo ngay, không tính vào giới hạn tần suất.
        tts.ensure_available()
        key = token_digest(f"tts:{client_ip(request)}")
        TTS_PER_IP.limit = settings.tts_per_ip_per_minute
        if TTS_PER_IP.blocked(key):
            raise tts.TtsRateLimitError("Bạn nhờ đọc hơi nhanh, chờ chút rồi thử lại nhé.")
        TTS_PER_IP.hit(key)
        cached = tts.synthesize(payload.text, language=payload.language, style=payload.style)
        store.put(cached)
    return Response(
        content=cached.data, media_type=cached.content_type, headers=_audio_headers(etag)
    )
