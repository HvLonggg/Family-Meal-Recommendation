import unicodedata
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

VoiceLanguage = Literal["vi", "en"]
VoiceStyle = Literal["warm", "calm"]

# Trần cứng của lược đồ; trần thật (mặc định 400) lấy từ cài đặt và kiểm tra ở router.
HARD_MAX_CHARS = 2000


class VoiceStatus(BaseModel):
    tts: Literal["neural", "unavailable"]
    voices: dict[VoiceLanguage, str]
    max_chars: int


class TtsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=HARD_MAX_CHARS)
    language: VoiceLanguage = "vi"
    style: VoiceStyle = "warm"

    @field_validator("text")
    @classmethod
    def normalize_text(cls, value: str) -> str:
        # Cùng một câu (khác khoảng trắng/dạng Unicode) dùng chung một bản ghi âm trong bộ đệm.
        cleaned = " ".join(unicodedata.normalize("NFC", value).split())
        if not cleaned:
            raise ValueError("Cần có nội dung để đọc.")
        return cleaned
