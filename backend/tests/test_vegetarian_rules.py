"""Ngày ăn chay theo lịch đang dùng: dương lịch hiểu số ngày/tháng dương, âm lịch hiểu số âm."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.core.lunar import lunar_from_date, solar_to_lunar
from app.modules.account.preferences import UserPreferences, read_preferences
from app.modules.account.vegetarian import is_vegetarian_day
from app.modules.assistant import household

VIETNAM = ZoneInfo("Asia/Ho_Chi_Minh")


def prefs(**values: object) -> UserPreferences:
    return read_preferences(values)


@pytest.mark.parametrize(
    ("solar", "expected"),
    [
        ((2023, 1, 22), (1, 1, 2023, False)),
        ((2024, 2, 10), (1, 1, 2024, False)),
        ((2025, 1, 29), (1, 1, 2025, False)),
        ((2026, 2, 17), (1, 1, 2026, False)),
        ((2026, 2, 16), (29, 12, 2025, False)),
        ((2026, 9, 25), (15, 8, 2026, False)),
        # Tháng nhuận: 2023 nhuận tháng 2, 2025 nhuận tháng 6.
        ((2023, 3, 22), (1, 2, 2023, True)),
        ((2025, 6, 25), (1, 6, 2025, False)),
        ((2025, 7, 25), (1, 6, 2025, True)),
    ],
)
def test_python_lunar_calendar_matches_the_frontend_helper(
    solar: tuple[int, int, int], expected: tuple[int, int, int, bool]
) -> None:
    lunar = solar_to_lunar(*solar)
    assert (lunar.day, lunar.month, lunar.year, lunar.leap) == expected


def test_solar_mode_reads_chosen_days_as_gregorian_days() -> None:
    settings = prefs(calendar_mode="solar", vegetarian_month_days=[15])
    assert is_vegetarian_day(settings, date(2026, 9, 15))
    # 25/9/2026 là rằm âm lịch nhưng không phải ngày 15 dương.
    assert not is_vegetarian_day(settings, date(2026, 9, 25))
    assert not is_vegetarian_day(settings, date(2026, 9, 16))


def test_lunar_mode_reads_chosen_days_as_lunar_days() -> None:
    settings = prefs(calendar_mode="lunar", vegetarian_month_days=[15])
    assert is_vegetarian_day(settings, date(2026, 9, 25))
    assert not is_vegetarian_day(settings, date(2026, 9, 15))
    # Cùng danh sách ngày nhưng đổi lịch thì đổi cách hiểu.
    assert is_vegetarian_day(
        settings.model_copy(update={"calendar_mode": "solar"}), date(2026, 9, 15)
    )


def test_chosen_months_follow_the_active_calendar_including_leap_months() -> None:
    # Ngày 1 các tháng 6. Năm 2025 nhuận tháng 6 âm lịch (25/7 → 22/8).
    lunar = prefs(calendar_mode="lunar", vegetarian_month_days=[1], vegetarian_months=[6])
    assert is_vegetarian_day(lunar, date(2025, 6, 25))  # mùng 1 tháng 6
    assert is_vegetarian_day(lunar, date(2025, 7, 25))  # mùng 1 tháng 6 nhuận
    assert not is_vegetarian_day(lunar, date(2025, 6, 1))  # mùng 6 tháng 5
    assert not is_vegetarian_day(lunar, date(2025, 8, 23))  # mùng 1 tháng 7

    solar = prefs(calendar_mode="solar", vegetarian_month_days=[1], vegetarian_months=[6])
    assert is_vegetarian_day(solar, date(2025, 6, 1))
    assert not is_vegetarian_day(solar, date(2025, 7, 1))
    assert not is_vegetarian_day(solar, date(2025, 6, 25))


def test_weekday_rule_is_independent_of_the_calendar_but_not_of_months() -> None:
    for mode in ("solar", "lunar"):
        settings = prefs(calendar_mode=mode, vegetarian_weekdays=[0])
        assert is_vegetarian_day(settings, date(2026, 11, 30))  # Thứ Hai
        assert not is_vegetarian_day(settings, date(2026, 12, 1))  # Thứ Ba
    # Lọc tháng cũng theo lịch đang dùng: 30/11/2026 là mùng 1 tháng 10 âm lịch.
    in_lunar_ten = prefs(calendar_mode="lunar", vegetarian_weekdays=[0], vegetarian_months=[10])
    assert is_vegetarian_day(in_lunar_ten, date(2026, 11, 30))
    assert not is_vegetarian_day(
        prefs(calendar_mode="lunar", vegetarian_weekdays=[0], vegetarian_months=[11]),
        date(2026, 11, 30),
    )


def test_first_and_fifteenth_toggle_follows_the_calendar() -> None:
    solar = prefs(calendar_mode="solar", vegetarian_lunar_days=True)
    assert is_vegetarian_day(solar, date(2026, 12, 1))
    assert is_vegetarian_day(solar, date(2026, 12, 15))
    assert not is_vegetarian_day(solar, date(2026, 9, 25))
    lunar = prefs(calendar_mode="lunar", vegetarian_lunar_days=True)
    assert is_vegetarian_day(lunar, date(2026, 9, 25))  # rằm tháng Tám
    assert is_vegetarian_day(lunar, date(2026, 2, 17))  # mùng 1 Tết
    assert not is_vegetarian_day(lunar, date(2026, 12, 1))
    assert not is_vegetarian_day(prefs(calendar_mode="lunar"), date(2026, 9, 25))


def test_day_thirty_only_exists_in_long_lunar_months() -> None:
    settings = prefs(calendar_mode="lunar", vegetarian_month_days=[30])
    matched = [
        day
        for day in (date(2026, 1, 1) + timedelta(days=offset) for offset in range(365))
        if is_vegetarian_day(settings, day)
    ]
    assert matched
    assert all(lunar_from_date(day).day == 30 for day in matched)
    # Tháng thiếu (29 ngày) không có ngày 30: số ngày khớp ít hơn số tháng âm trong năm.
    assert len(matched) < 13


def test_solar_month_boundaries_skip_days_that_do_not_exist() -> None:
    settings = prefs(calendar_mode="solar", vegetarian_month_days=[29, 30, 31])
    assert not is_vegetarian_day(settings, date(2026, 2, 28))
    assert is_vegetarian_day(settings, date(2026, 3, 31))
    assert not is_vegetarian_day(settings, date(2026, 4, 28))
    assert is_vegetarian_day(settings, date(2026, 4, 30))


def test_assistant_uses_the_shared_rule_for_today() -> None:
    lunar = prefs(calendar_mode="lunar", vegetarian_month_days=[15])
    assert household._vegetarian_today(lunar, datetime(2026, 9, 25, 9, tzinfo=VIETNAM))
    assert not household._vegetarian_today(lunar, datetime(2026, 9, 15, 9, tzinfo=VIETNAM))
    solar = prefs(calendar_mode="solar", vegetarian_month_days=[15])
    assert household._vegetarian_today(solar, datetime(2026, 9, 15, 9, tzinfo=VIETNAM))
    assert not household._vegetarian_today(solar, datetime(2026, 9, 25, 9, tzinfo=VIETNAM))
    # Bật mùng 1/rằm cũng làm gợi ý chuyển sang món chay.
    fasting = prefs(calendar_mode="lunar", vegetarian_lunar_days=True)
    engine_prefs, applied = household.from_settings(
        fasting, now=datetime(2026, 9, 25, 9, tzinfo=VIETNAM)
    )
    assert engine_prefs.vegetarian
    assert any("ăn chay" in item for item in applied)
