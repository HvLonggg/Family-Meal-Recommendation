"""Quy tắc ngày ăn chay cố định trong Cài đặt: một hàm dùng chung cho mọi nơi tính ở máy chủ.

Bản Python của `matchesVegetarianRule`/`resolveVegetarianDay` trong
`frontend/src/features/planner/plannerCalendar.ts`; hai bên phải cho cùng kết quả.

Con số ngày/tháng người dùng chọn hiểu theo lịch đang dùng (`calendar_mode`):
- dương lịch: ngày 1–31 và tháng 1–12 của lịch Gregorian;
- âm lịch: ngày 1–30 và tháng 1–12 âm lịch (tháng nhuận tính như tháng cùng số; tháng thiếu không có
  ngày 30 thì bỏ qua ngày đó).
Thứ trong tuần không phụ thuộc lịch.
"""

from datetime import date
from typing import Literal

from app.core.lunar import lunar_from_date
from app.modules.account.preferences import UserPreferences

CalendarMode = Literal["solar", "lunar"]


def calendar_day_month(value: date, calendar: CalendarMode) -> tuple[int, int]:
    """(ngày, tháng) của `value` theo lịch đã chọn."""
    if calendar == "lunar":
        lunar = lunar_from_date(value)
        return lunar.day, lunar.month
    return value.day, value.month


def is_vegetarian_day(settings: UserPreferences, value: date) -> bool:
    """Ngày `value` có ăn chay theo lịch cố định, hoặc mùng 1/rằm (ngày 1 và 15) nếu người dùng bật.

    Chưa tính các lần bật/tắt thủ công từng ngày (bảng `user_vegetarian_days`): nơi nào có phiên
    truy vấn thì để dữ liệu thủ công ghi đè kết quả này.
    """
    has_fixed_rule = bool(settings.vegetarian_month_days or settings.vegetarian_weekdays)
    if not has_fixed_rule and not settings.vegetarian_lunar_days:
        return False
    day, month = calendar_day_month(value, settings.calendar_mode)
    in_chosen_months = not settings.vegetarian_months or month in settings.vegetarian_months
    if (
        has_fixed_rule
        and in_chosen_months
        and (
            day in settings.vegetarian_month_days or value.weekday() in settings.vegetarian_weekdays
        )
    ):
        return True
    return settings.vegetarian_lunar_days and day in (1, 15)
