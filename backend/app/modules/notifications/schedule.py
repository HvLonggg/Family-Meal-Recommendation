"""Tính giờ nhắc theo múi giờ của người dùng (mặc định giờ Việt Nam, không có giờ mùa hè)."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.modules.account.preferences import DEFAULT_TIMEZONE, UserPreferences

MEAL_SLOTS = ("breakfast", "lunch", "dinner")
# Bộ lập lịch chạy mỗi phút (trong máy chủ) hoặc mỗi 10 phút (GitHub Actions khi máy chủ ngủ):
# lời nhắc còn gửi nếu trễ trong khoảng này, quá nữa thì bỏ (nhắc bữa trưa lúc 3 giờ chiều vô ích).
MEAL_WINDOW = timedelta(minutes=90)
WEEKLY_WINDOW = timedelta(hours=3)
# Thứ Bảy (ISO weekday() = 5).
WEEKLY_DAY = 5


def user_zone(preferences: UserPreferences) -> ZoneInfo:
    try:
        return ZoneInfo(preferences.timezone or DEFAULT_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TIMEZONE)


def parse_hhmm(value: str) -> time:
    hour, minute = value.split(":", 1)
    return time(int(hour), int(minute))


def local_now(now: datetime, preferences: UserPreferences) -> datetime:
    if now.tzinfo is None:
        raise ValueError("Notification scheduler requires a timezone-aware datetime.")
    return now.astimezone(user_zone(preferences))


def in_quiet_hours(now: datetime, preferences: UserPreferences) -> bool:
    """Giờ yên lặng (có thể qua nửa đêm, ví dụ 22:00 → 06:00)."""
    if not preferences.quiet_hours:
        return False
    current = local_now(now, preferences).time()
    start = parse_hhmm(preferences.quiet_hours_start)
    end = parse_hhmm(preferences.quiet_hours_end)
    if start == end:
        return False
    if start < end:
        return start <= current < end
    return current >= start or current < end


def _window_open(local: datetime, at: time, window: timedelta) -> bool:
    scheduled = datetime.combine(local.date(), at, tzinfo=local.tzinfo)
    return scheduled <= local < scheduled + window


def meal_reminder_time(preferences: UserPreferences, meal: str) -> time:
    return parse_hhmm(getattr(preferences, f"meal_reminder_{meal}"))


def due_meal_slots(now: datetime, preferences: UserPreferences) -> list[tuple[date, str]]:
    """Các bữa (ngày địa phương, bữa) đang trong khung nhắc."""
    if not preferences.push_meal_reminders:
        return []
    local = local_now(now, preferences)
    return [
        (local.date(), meal)
        for meal in MEAL_SLOTS
        if _window_open(local, meal_reminder_time(preferences, meal), MEAL_WINDOW)
    ]


def due_weekly_week(now: datetime, preferences: UserPreferences) -> date | None:
    """Thứ Hai của tuần tới nếu đang trong khung nhắc tối thứ Bảy, ngược lại None."""
    if not preferences.push_weekly_plan:
        return None
    local = local_now(now, preferences)
    if local.weekday() != WEEKLY_DAY:
        return None
    if not _window_open(local, parse_hhmm(preferences.weekly_plan_push_time), WEEKLY_WINDOW):
        return None
    return local.date() + timedelta(days=7 - local.weekday())
