"""Thông báo theo lịch: nhắc bữa, nhắc kế hoạch tuần, tin mới, hộp thư, cron; email bảo mật."""

from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.modules.account.preferences import UserPreferences, read_preferences
from app.modules.articles.models import Article
from app.modules.auth import email as auth_email
from app.modules.auth.models import SecurityEmailOutbox, User
from app.modules.notifications import schedule, service
from app.modules.notifications.models import Announcement, UserNotification
from app.modules.planner.models import UserMealPlanItem
from app.modules.recipes.models import Recipe
from tests.helpers import login, promote_to_admin, register_and_login
from tests.test_planner import seed_planner_recipes

API = "/api/v1"
CRON = "test-cron-secret-0123456789-not-real"
VN = timedelta(hours=7)
# Thứ Bảy 19/12/2026.
SATURDAY = date(2026, 12, 19)


def vn(day: date, hour: int, minute: int = 0) -> datetime:
    """Giờ Việt Nam (UTC+7, không có giờ mùa hè) đổi sang UTC."""
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC) - VN


def prefs(**values: Any) -> UserPreferences:
    return UserPreferences.model_validate(values)


# --- Tính giờ ----------------------------------------------------------------------------


def test_meal_windows_follow_vietnam_time_without_dst() -> None:
    defaults = prefs()
    assert schedule.due_meal_slots(vn(SATURDAY, 6, 29), defaults) == []
    assert schedule.due_meal_slots(vn(SATURDAY, 6, 30), defaults) == [(SATURDAY, "breakfast")]
    assert schedule.due_meal_slots(vn(SATURDAY, 7, 59), defaults) == [(SATURDAY, "breakfast")]
    assert schedule.due_meal_slots(vn(SATURDAY, 8, 0), defaults) == []  # quá 90 phút
    assert schedule.due_meal_slots(vn(SATURDAY, 16, 45), defaults) == [(SATURDAY, "dinner")]
    # 23:30 UTC thứ Sáu là 06:30 thứ Bảy ở Việt Nam: ngày địa phương, không phải ngày UTC.
    friday_utc = datetime(2026, 12, 18, 23, 30, tzinfo=UTC)
    assert schedule.due_meal_slots(friday_utc, defaults) == [(SATURDAY, "breakfast")]
    # Giờ Việt Nam cố định quanh năm: tháng 3 và tháng 11 (đổi giờ ở châu Âu/Mỹ) vẫn +7.
    for day in (date(2026, 3, 29), date(2026, 11, 1)):
        assert schedule.due_meal_slots(vn(day, 10, 30), defaults) == [(day, "lunch")]


def test_custom_times_timezone_and_toggle() -> None:
    custom = prefs(meal_reminder_dinner="18:15")
    assert schedule.due_meal_slots(vn(SATURDAY, 18, 20), custom) == [(SATURDAY, "dinner")]
    tokyo = prefs(timezone="Asia/Tokyo")  # UTC+9
    tokyo_morning = datetime(2026, 12, 18, 21, 40, tzinfo=UTC)  # 06:40 thứ Bảy ở Tokyo
    assert schedule.due_meal_slots(tokyo_morning, tokyo) == [(SATURDAY, "breakfast")]
    assert schedule.due_meal_slots(vn(SATURDAY, 6, 40), prefs(push_meal_reminders=False)) == []
    with pytest.raises(ValueError):
        prefs(timezone="Mars/Olympus")
    with pytest.raises(ValueError):
        prefs(meal_reminder_lunch="25:00")
    # Dữ liệu cũ hỏng không làm hỏng cả thiết lập.
    assert read_preferences({"timezone": "bad", "language": "en"}).timezone == "Asia/Ho_Chi_Minh"


def test_quiet_hours_wrap_midnight() -> None:
    defaults = prefs()
    assert schedule.in_quiet_hours(vn(SATURDAY, 23, 0), defaults)
    assert schedule.in_quiet_hours(vn(SATURDAY, 5, 59), defaults)
    assert not schedule.in_quiet_hours(vn(SATURDAY, 6, 0), defaults)
    assert not schedule.in_quiet_hours(vn(SATURDAY, 23, 0), prefs(quiet_hours=False))
    daytime = prefs(quiet_hours_start="13:00", quiet_hours_end="14:00")
    assert schedule.in_quiet_hours(vn(SATURDAY, 13, 30), daytime)
    assert not schedule.in_quiet_hours(vn(SATURDAY, 14, 0), daytime)


def test_weekly_window_is_saturday_evening_local() -> None:
    defaults = prefs()
    assert schedule.due_weekly_week(vn(SATURDAY, 19, 0), defaults) == date(2026, 12, 21)
    assert schedule.due_weekly_week(vn(SATURDAY, 21, 59), defaults) == date(2026, 12, 21)
    assert schedule.due_weekly_week(vn(SATURDAY, 22, 0), defaults) is None
    assert schedule.due_weekly_week(vn(SATURDAY - timedelta(days=1), 19, 30), defaults) is None
    assert schedule.due_weekly_week(vn(SATURDAY, 19, 30), prefs(push_weekly_plan=False)) is None


# --- Nhắc bữa / tuần trong CSDL ----------------------------------------------------------


def _user(factory: sessionmaker[Session], email: str) -> User:
    with factory() as session:
        user = session.scalar(select(User).where(User.email == email))
        assert user is not None
        session.expunge(user)
        return user


def _set_prefs(factory: sessionmaker[Session], email: str, **values: Any) -> None:
    with factory() as session:
        user = session.scalar(select(User).where(User.email == email))
        assert user is not None
        user.preferences = {**(user.preferences or {}), **values}
        session.commit()


def _plan(factory: sessionmaker[Session], email: str, day: date, meal: str, slug: str) -> None:
    with factory() as session:
        user = session.scalar(select(User).where(User.email == email))
        recipe = session.scalar(select(Recipe).where(Recipe.slug == slug))
        assert user is not None and recipe is not None
        session.add(
            UserMealPlanItem(user_id=user.id, recipe_id=recipe.id, plan_date=day, meal_type=meal)
        )
        session.commit()


def _inbox(factory: sessionmaker[Session], email: str) -> list[UserNotification]:
    user = _user(factory, email)
    with factory() as session:
        return list(
            session.scalars(
                select(UserNotification)
                .where(UserNotification.user_id == user.id)
                .order_by(UserNotification.created_at)
            )
        )


def test_meal_reminder_names_dishes_once_and_respects_preferences(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = database_session_factory
    seed_planner_recipes(factory)
    register_and_login(client, "meal@example.com")
    register_and_login(client, "optout@example.com")
    for email in ("meal@example.com", "optout@example.com"):
        _plan(factory, email, SATURDAY, "dinner", "canh-chua-ca")
        _plan(factory, email, SATURDAY, "dinner", "bun-cha-ha-noi")
    _plan(factory, "meal@example.com", SATURDAY, "lunch", "canh-chua-ca")
    _set_prefs(factory, "optout@example.com", push_meal_reminders=False)
    pushes: list[dict[str, Any]] = []
    monkeypatch.setattr(service, "push_to_user", lambda _s, _u, message: pushes.append(message))

    with factory() as session:
        assert service.send_meal_reminders(session, vn(SATURDAY, 16, 31)) == 1
    with factory() as session:  # chạy lại (cron + worker trùng nhau): không gửi lặp
        assert service.send_meal_reminders(session, vn(SATURDAY, 16, 45)) == 0

    [notification] = _inbox(factory, "meal@example.com")
    assert notification.kind == "meal_reminder"
    assert notification.dedupe_key == "meal:2026-12-19:dinner"
    assert notification.title == "Đến giờ chuẩn bị bữa tối"
    assert "Canh chua cá" in notification.body and "Bún chả Hà Nội" in notification.body
    assert notification.url == "/planner?date=2026-12-19&meal=dinner"
    assert _inbox(factory, "optout@example.com") == []
    assert [message["kind"] for message in pushes] == ["meal-reminder"]
    assert pushes[0]["url"] == notification.url


def test_quiet_hours_keep_inbox_but_skip_push(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = database_session_factory
    seed_planner_recipes(factory)
    register_and_login(client, "early@example.com")
    _plan(factory, "early@example.com", SATURDAY, "breakfast", "canh-chua-ca")
    _set_prefs(factory, "early@example.com", meal_reminder_breakfast="05:30")
    pushes: list[dict[str, Any]] = []
    monkeypatch.setattr(service, "push_to_user", lambda _s, _u, message: pushes.append(message))
    with factory() as session:
        assert service.send_meal_reminders(session, vn(SATURDAY, 5, 35)) == 1
    [notification] = _inbox(factory, "early@example.com")
    assert notification.pushed_at is None
    assert pushes == []


def test_weekly_reminder_only_when_next_week_is_incomplete(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = database_session_factory
    seed_planner_recipes(factory)
    register_and_login(client, "empty@example.com")
    register_and_login(client, "full@example.com")
    monday = date(2026, 12, 21)
    with factory() as session:
        user = session.scalar(select(User).where(User.email == "full@example.com"))
        recipe = session.scalar(select(Recipe).where(Recipe.slug == "canh-chua-ca"))
        assert user is not None and recipe is not None
        for offset in range(7):
            for meal in ("breakfast", "lunch", "dinner"):
                session.add(
                    UserMealPlanItem(
                        user_id=user.id,
                        recipe_id=recipe.id,
                        plan_date=monday + timedelta(days=offset),
                        meal_type=meal,
                    )
                )
        session.commit()
    monkeypatch.setattr(service, "push_to_user", lambda *_: False)

    with factory() as session:
        assert service.send_weekly_plan_reminders(session, vn(SATURDAY, 18, 0)) == 0  # chưa tới giờ
        assert service.send_weekly_plan_reminders(session, vn(SATURDAY, 19, 5)) == 1
        assert service.send_weekly_plan_reminders(session, vn(SATURDAY, 20, 0)) == 0
    [notification] = _inbox(factory, "empty@example.com")
    assert notification.dedupe_key == "weekly:2026-12-21"
    assert "21/12–27/12" in notification.body
    assert notification.url == "/planner?date=2026-12-21"
    assert _inbox(factory, "full@example.com") == []


# --- Tin mới / cập nhật ứng dụng -----------------------------------------------------------


def test_admin_announcement_fans_out_to_opted_in_users_once(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = database_session_factory
    register_and_login(client, "admin@example.com")
    promote_to_admin(factory, "admin@example.com")
    admin = login(client, "admin@example.com")
    user = register_and_login(client, "reader@example.com")
    register_and_login(client, "nonews@example.com")
    _set_prefs(factory, "nonews@example.com", push_announcements=False)
    monkeypatch.setattr(service, "push_to_user", lambda *_: True)

    payload = {"title": "Bếp Việt 2.0", "body": "Thêm chuông bếp mới.", "url": "/cook"}
    assert client.post(f"{API}/admin/announcements", json=payload, headers=user).status_code == 403
    bad = client.post(
        f"{API}/admin/announcements", json={**payload, "url": "https://evil.test"}, headers=admin
    )
    assert bad.status_code == 422
    created = client.post(f"{API}/admin/announcements", json=payload, headers=admin)
    assert created.status_code == 201, created.text

    now = datetime.now(UTC) + timedelta(seconds=1)
    with factory() as session:
        assert service.deliver_announcements(session, now) == 2  # admin + reader
    with factory() as session:
        assert service.deliver_announcements(session, now) == 0
        announcement = session.scalars(select(Announcement)).one()
        assert announcement.delivered_at is not None

    inbox = client.get(f"{API}/notifications", headers=user).json()
    assert inbox["unread"] == 1
    assert inbox["data"][0]["title"] == "Bếp Việt 2.0"
    assert (
        client.get(f"{API}/notifications", headers=login(client, "nonews@example.com")).json()[
            "data"
        ]
        == []
    )
    first = inbox["data"][0]["id"]
    assert client.post(f"{API}/notifications/{first}/read", headers=user).status_code == 204
    assert client.get(f"{API}/notifications", headers=user).json()["unread"] == 0


def test_new_editorial_article_becomes_one_announcement(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    factory = database_session_factory
    now = datetime.now(UTC)
    with factory() as session:
        for kind, slug in (("editorial", "mua-dong-nau-gi"), ("story", "bep-nha-toi")):
            session.add(
                Article(
                    kind=kind,
                    slug=slug,
                    title="Mùa đông nấu gì",
                    excerpt="Gợi ý món ấm bụng.",
                    body="...",
                    category="Mẹo bếp",
                    status="published",
                    published_at=now - timedelta(hours=1),
                )
            )
        session.commit()
    with factory() as session:
        assert service.announce_new_articles(session, now) == 1
        assert service.announce_new_articles(session, now) == 0
        announcement = session.scalars(select(Announcement)).one()
        assert announcement.url == "/articles/mua-dong-nau-gi"
        assert announcement.title.startswith("Bài viết mới:")


# --- Cron ---------------------------------------------------------------------------------


def test_cron_dispatch_requires_secret(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    url = f"{API}/internal/notifications/dispatch"
    monkeypatch.setenv("BEP_VIET_CRON_SECRET", "")
    get_settings.cache_clear()
    assert client.post(url, headers={"X-Cron-Secret": CRON}).status_code == 503
    monkeypatch.setenv("BEP_VIET_CRON_SECRET", CRON)
    get_settings.cache_clear()
    try:
        assert client.post(url).status_code == 401
        assert client.post(url, headers={"X-Cron-Secret": "wrong"}).status_code == 401
        calls: list[datetime | None] = []
        monkeypatch.setattr(
            service,
            "run_notification_cycle",
            lambda now=None, session_factory=None: calls.append(now) or service.NotificationRun(),
        )
        ok = client.post(url, headers={"X-Cron-Secret": CRON})
        assert ok.status_code == 200, ok.text
        assert ok.json()["meal_reminders"] == 0 and calls == [None]
    finally:
        get_settings.cache_clear()


def test_full_cycle_runs_every_step(
    client: TestClient,
    database_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = database_session_factory
    seed_planner_recipes(factory)
    register_and_login(client, "cycle@example.com")
    _plan(factory, "cycle@example.com", SATURDAY, "lunch", "canh-chua-ca")
    monkeypatch.setattr(service, "push_to_user", lambda *_: False)
    run = service.run_notification_cycle(vn(SATURDAY, 19, 10), factory)
    assert run.weekly_reminders == 1
    run = service.run_notification_cycle(vn(SATURDAY, 10, 40), factory)
    assert run.meal_reminders == 1


# --- Email bảo mật -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("event", "subject", "action"),
    [
        ("password_change", "Mật khẩu Bếp Việt đã thay đổi", "/forgot-password"),
        ("password_reset", "Mật khẩu Bếp Việt đã được đặt lại", "/forgot-password"),
        ("email_change", "Email đăng nhập Bếp Việt đã thay đổi", "mailto:"),
        ("email_change_new", "Email này đã được liên kết với Bếp Việt", "mailto:"),
        ("account_deleted", "Tài khoản Bếp Việt đã được xóa", "mailto:"),
    ],
)
def test_security_email_templates(
    monkeypatch: pytest.MonkeyPatch, event: str, subject: str, action: str
) -> None:
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(auth_email, "_send_message", lambda **message: sent.append(message))
    auth_email.send_security_notification(
        recipient="lan@example.com",
        event=event,
        occurred_at=datetime(2026, 12, 18, 7, 5, tzinfo=UTC),
    )
    [message] = sent
    assert message["subject"] == f"{subject} | Bếp Việt"
    for body in (message["text"], message["html"]):
        assert "14:05, 18/12/2026 (giờ Việt Nam)" in body
        assert "lan@example.com" in body
        assert action in body
        assert "Không phải bạn?" in body
    assert "<script" not in message["html"]


def test_email_shell_is_responsive_and_links_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    html = auth_email._branded_html("<p>Nội dung</p>", "support@example.com", preheader="Xin chào")
    assert "<html lang='vi'" in html and "role='article'" in html
    assert "@media only screen and (max-width:620px)" in html
    assert "/account/settings" in html and "Quản lý thông báo" in html
    text = auth_email._branded_plain_text("Nội dung", "support@example.com")
    assert "Quản lý thông báo:" in text and "Hỗ trợ: support@example.com" in text


def test_email_change_alerts_old_and_confirms_new_address(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    headers = register_and_login(client, "old.addr@example.com")
    requested = client.post(
        f"{API}/auth/change-email",
        headers=headers,
        json={"new_email": "new.addr@example.com", "current_password": "Test-Only-No-Login-2026!"},
    )
    assert requested.status_code == 200, requested.text
    challenge = requested.json()
    confirmed = client.post(
        f"{API}/auth/change-email/confirm",
        headers=headers,
        json={"challenge_id": challenge["challenge_id"], "code": challenge["development_code"]},
    )
    assert confirmed.status_code == 200, confirmed.text
    with database_session_factory() as session:
        events = {
            (row.recipient, row.event)
            for row in session.scalars(
                select(SecurityEmailOutbox).where(SecurityEmailOutbox.event.like("email_change%"))
            )
        }
    assert events == {
        ("old.addr@example.com", "email_change"),
        ("new.addr@example.com", "email_change_new"),
    }


def test_account_deletion_sends_goodbye_email(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent: list[str] = []
    monkeypatch.setattr(
        "app.modules.account.router.send_account_deleted_email", lambda email: sent.append(email)
    )
    headers = register_and_login(client, "bye@example.com")
    deleted = client.post(
        f"{API}/account/delete",
        headers=headers,
        json={"confirmation": "XÓA", "password": "Test-Only-No-Login-2026!"},
    )
    assert deleted.status_code == 200, deleted.text
    assert sent == ["bye@example.com"]
