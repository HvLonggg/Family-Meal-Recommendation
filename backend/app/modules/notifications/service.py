"""Tạo, lưu và đẩy thông báo theo lịch.

Mỗi lời nhắc được ghi vào `user_notifications` với `dedupe_key` duy nhất theo người dùng
(ví dụ `meal:2026-12-19:dinner`), nên bộ lập lịch trong máy chủ và lượt gọi cron từ GitHub
Actions có chạy trùng, chạy lại hay chạy sau khi máy chủ thức dậy cũng không gửi hai lần.
"""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.modules.account.preferences import UserPreferences, read_preferences
from app.modules.auth.models import User
from app.modules.cooking import webpush
from app.modules.cooking.models import UserPushSubscription
from app.modules.notifications.models import Announcement, UserNotification
from app.modules.notifications.schedule import (
    MEAL_SLOTS,
    due_meal_slots,
    due_weekly_week,
    in_quiet_hours,
)
from app.modules.planner.models import UserMealPlanItem
from app.modules.recipes.models import Recipe

logger = logging.getLogger("bep_viet.notifications")

MEAL_LABELS = {"breakfast": "sáng", "lunch": "trưa", "dinner": "tối"}
WEEKDAYS = ("Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ Nhật")
WEEKLY_PLAN_SLOTS = 21
ANNOUNCEMENT_BATCH = 500
ARTICLE_LOOKBACK = timedelta(days=2)
KEEP_NOTIFICATIONS = timedelta(days=60)
USER_PAGE = 500
PUSH_KINDS = {
    "meal_reminder": "meal-reminder",
    "weekly_plan": "weekly-plan",
    "announcement": "announcement",
}


class NotificationRun(BaseModel):
    cook_timers: int = 0
    meal_reminders: int = 0
    weekly_reminders: int = 0
    announcements: int = 0


def _clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else f"{text[: limit - 1].rstrip()}…"


def _utc(now: datetime | None) -> datetime:
    value = now or datetime.now(UTC)
    if value.tzinfo is None:
        raise ValueError("Notification scheduler requires a timezone-aware datetime.")
    return value.astimezone(UTC)


# --- Gửi thông báo đẩy -------------------------------------------------------------------


def push_to_user(session: Session, user_id: UUID, message: dict[str, Any]) -> bool:
    """Đẩy tới mọi trình duyệt đã đăng ký của người dùng; True nếu ít nhất một nơi nhận."""
    if not webpush.push_enabled():
        return False
    delivered = False
    subscriptions = session.scalars(
        select(UserPushSubscription).where(UserPushSubscription.user_id == user_id)
    ).all()
    for subscription in subscriptions:
        target = webpush.PushTarget(subscription.endpoint, subscription.p256dh, subscription.auth)
        try:
            delivered = webpush.send(target, message, ttl=6 * 3600) or delivered
        except webpush.PushGoneError:
            session.delete(subscription)
    return delivered


def notify(
    session: Session,
    *,
    user_id: UUID,
    preferences: UserPreferences,
    kind: str,
    dedupe_key: str,
    title: str,
    body: str,
    url: str,
    now: datetime,
) -> UserNotification | None:
    """Lưu một thông báo (bỏ qua nếu đã có cùng khóa) rồi đẩy lên màn hình ngoài giờ yên lặng."""
    exists = session.scalar(
        select(UserNotification.id).where(
            UserNotification.user_id == user_id, UserNotification.dedupe_key == dedupe_key
        )
    )
    if exists is not None:
        return None
    notification = UserNotification(
        user_id=user_id,
        kind=kind,
        dedupe_key=dedupe_key,
        title=_clip(title, 160),
        body=_clip(body, 500),
        url=url if url.startswith("/") and not url.startswith("//") else "/",
        created_at=now,
    )
    try:
        # Ràng buộc duy nhất chặn hai lượt chạy song song cùng tạo một lời nhắc.
        with session.begin_nested():
            session.add(notification)
            session.flush()
    except IntegrityError:
        return None
    if not in_quiet_hours(now, preferences):
        message = {
            "kind": PUSH_KINDS.get(kind, "announcement"),
            "title": notification.title,
            "body": notification.body,
            "tag": f"bep-viet-{dedupe_key}",
            "url": notification.url,
        }
        if push_to_user(session, user_id, message):
            notification.pushed_at = now
    return notification


# --- Nhắc bữa ăn trong kế hoạch ----------------------------------------------------------


def _dish_list(names: list[str]) -> str:
    if len(names) <= 2:
        return " và ".join(names)
    return f"{names[0]}, {names[1]} và {len(names) - 2} món khác"


def meal_reminder_content(meal: str, plan_date: date, dishes: list[str]) -> tuple[str, str, str]:
    label = MEAL_LABELS.get(meal, "tối")
    title = f"Đến giờ chuẩn bị bữa {label}"
    body = f"Hôm nay bạn đã chọn {_dish_list(dishes)}. Chạm để xem kế hoạch và vào bếp."
    url = f"/planner?date={plan_date.isoformat()}&meal={meal}"
    return title, body, url


def _active_users(session: Session, user_ids: set[UUID] | None = None) -> list[User]:
    query = select(User).where(User.status == "active")
    if user_ids is not None:
        if not user_ids:
            return []
        query = query.where(User.id.in_(user_ids))
    return list(session.scalars(query.order_by(User.id)))


def send_meal_reminders(session: Session, now: datetime) -> int:
    now = _utc(now)
    today = now.date()
    # Mọi múi giờ đều nằm trong ngày UTC ±1.
    user_ids = set(
        session.scalars(
            select(UserMealPlanItem.user_id)
            .where(
                UserMealPlanItem.plan_date.between(today - timedelta(days=1), today + timedelta(1)),
                UserMealPlanItem.completion_status == "planned",
                UserMealPlanItem.meal_type.in_(MEAL_SLOTS),
            )
            .distinct()
        )
    )
    sent = 0
    for user in _active_users(session, user_ids):
        preferences = read_preferences(user.preferences)
        for plan_date, meal in due_meal_slots(now, preferences):
            dishes = list(
                session.scalars(
                    select(Recipe.name)
                    .join(UserMealPlanItem, UserMealPlanItem.recipe_id == Recipe.id)
                    .where(
                        UserMealPlanItem.user_id == user.id,
                        UserMealPlanItem.plan_date == plan_date,
                        UserMealPlanItem.meal_type == meal,
                        UserMealPlanItem.completion_status == "planned",
                    )
                    .order_by(UserMealPlanItem.created_at, Recipe.name)
                )
            )
            if not dishes:
                continue
            title, body, url = meal_reminder_content(meal, plan_date, dishes)
            if notify(
                session,
                user_id=user.id,
                preferences=preferences,
                kind="meal_reminder",
                dedupe_key=f"meal:{plan_date.isoformat()}:{meal}",
                title=title,
                body=body,
                url=url,
                now=now,
            ):
                sent += 1
    session.commit()
    return sent


# --- Nhắc chuẩn bị kế hoạch tuần mới -----------------------------------------------------


def weekly_reminder_content(week_start: date, planned: int) -> tuple[str, str, str]:
    week = f"{week_start:%d/%m}–{week_start + timedelta(days=6):%d/%m}"
    if planned <= 0:
        title = "Tuần mới sắp đến, lên thực đơn nhé"
        body = f"Tuần {week} chưa có bữa nào. Dành vài phút chọn món để cả tuần thong thả hơn."
    else:
        title = "Hoàn thiện thực đơn tuần tới"
        body = (
            f"Đã có {planned}/{WEEKLY_PLAN_SLOTS} bữa cho tuần {week}. "
            f"Bổ sung nốt {WEEKLY_PLAN_SLOTS - planned} bữa còn trống nhé."
        )
    return title, body, f"/planner?date={week_start.isoformat()}"


def planned_slots(session: Session, user_id: UUID, week_start: date) -> int:
    rows = session.execute(
        select(UserMealPlanItem.plan_date, UserMealPlanItem.meal_type)
        .where(
            UserMealPlanItem.user_id == user_id,
            UserMealPlanItem.plan_date >= week_start,
            UserMealPlanItem.plan_date < week_start + timedelta(days=7),
            UserMealPlanItem.meal_type.in_(MEAL_SLOTS),
        )
        .distinct()
    ).all()
    return min(len(rows), WEEKLY_PLAN_SLOTS)


def send_weekly_plan_reminders(session: Session, now: datetime) -> int:
    now = _utc(now)
    # Chỉ thứ Bảy (theo giờ địa phương ±1 ngày) mới có người cần nhắc: bỏ qua sớm các ngày khác.
    if now.weekday() not in (4, 5, 6):
        return 0
    sent = 0
    for user in _active_users(session):
        preferences = read_preferences(user.preferences)
        week_start = due_weekly_week(now, preferences)
        if week_start is None:
            continue
        planned = planned_slots(session, user.id, week_start)
        if planned >= WEEKLY_PLAN_SLOTS:
            continue
        title, body, url = weekly_reminder_content(week_start, planned)
        if notify(
            session,
            user_id=user.id,
            preferences=preferences,
            kind="weekly_plan",
            dedupe_key=f"weekly:{week_start.isoformat()}",
            title=title,
            body=body,
            url=url,
            now=now,
        ):
            sent += 1
    session.commit()
    return sent


# --- Tin bài mới và thông báo cập nhật ứng dụng -------------------------------------------


def publish_announcement(
    session: Session,
    *,
    kind: str,
    title: str,
    body: str,
    url: str,
    created_by: UUID | None = None,
    source_key: str | None = None,
    now: datetime | None = None,
) -> Announcement:
    announcement = Announcement(
        kind=kind,
        title=_clip(title, 160),
        body=body.strip(),
        url=url,
        created_by=created_by,
        source_key=source_key,
        published_at=_utc(now),
    )
    session.add(announcement)
    session.commit()
    session.refresh(announcement)
    return announcement


def announce_new_articles(session: Session, now: datetime) -> int:
    """Bài biên tập vừa xuất bản tự thành tin mới (một lần mỗi bài)."""
    from app.modules.articles.models import Article

    now = _utc(now)
    articles = session.scalars(
        select(Article).where(
            Article.kind == "editorial",
            Article.status == "published",
            Article.published_at.is_not(None),
            Article.published_at >= now - ARTICLE_LOOKBACK,
            Article.published_at <= now,
        )
    ).all()
    created = 0
    for article in articles:
        key = f"article:{article.id}"
        if session.scalar(select(Announcement.id).where(Announcement.source_key == key)):
            continue
        try:
            with session.begin_nested():
                session.add(
                    Announcement(
                        kind="article",
                        source_key=key,
                        title=_clip(f"Bài viết mới: {article.title}", 160),
                        body=_clip(article.excerpt, 400),
                        url=f"/articles/{article.slug}",
                        published_at=now,
                    )
                )
                session.flush()
            created += 1
        except IntegrityError:
            continue
    session.commit()
    return created


def deliver_announcements(
    session: Session, now: datetime, *, limit: int = ANNOUNCEMENT_BATCH
) -> int:
    """Chuyển tin tới từng người dùng theo lượt (giới hạn mỗi lần chạy)."""
    now = _utc(now)
    delivered = 0
    pending = session.scalars(
        select(Announcement)
        .where(Announcement.delivered_at.is_(None), Announcement.published_at <= now)
        .order_by(Announcement.published_at)
    ).all()
    for announcement in pending:
        key = f"announcement:{announcement.id}"
        done = select(UserNotification.user_id).where(UserNotification.dedupe_key == key)
        users = list(
            session.scalars(
                select(User)
                .where(User.status == "active", User.id.not_in(done))
                .order_by(User.id)
                .limit(USER_PAGE)
            )
        )
        for user in users:
            if delivered >= limit:
                session.commit()
                return delivered
            preferences = read_preferences(user.preferences)
            if not preferences.push_announcements:
                # Ghi nhận đã xét (không hiện trong hộp thư) để lượt sau không xét lại.
                notification = UserNotification(
                    user_id=user.id,
                    kind="announcement_skipped",
                    dedupe_key=key,
                    title="",
                    body="",
                    url="/",
                    created_at=now,
                    read_at=now,
                )
                try:
                    with session.begin_nested():
                        session.add(notification)
                        session.flush()
                except IntegrityError:
                    pass
                continue
            if notify(
                session,
                user_id=user.id,
                preferences=preferences,
                kind="announcement",
                dedupe_key=key,
                title=announcement.title,
                body=announcement.body,
                url=announcement.url,
                now=now,
            ):
                delivered += 1
        if len(users) < USER_PAGE:
            announcement.delivered_at = now
        session.commit()
    return delivered


# --- Hộp thông báo -----------------------------------------------------------------------

VISIBLE_KINDS = ("meal_reminder", "weekly_plan", "announcement")


def list_notifications(
    session: Session, user_id: UUID, *, limit: int = 30
) -> tuple[list[UserNotification], int]:
    items = list(
        session.scalars(
            select(UserNotification)
            .where(UserNotification.user_id == user_id, UserNotification.kind.in_(VISIBLE_KINDS))
            .order_by(UserNotification.created_at.desc(), UserNotification.id)
            .limit(limit)
        )
    )
    unread = session.scalar(
        select(func.count())
        .select_from(UserNotification)
        .where(
            UserNotification.user_id == user_id,
            UserNotification.kind.in_(VISIBLE_KINDS),
            UserNotification.read_at.is_(None),
        )
    )
    return items, int(unread or 0)


def mark_read(session: Session, user_id: UUID, notification_id: UUID | None = None) -> None:
    query = update(UserNotification).where(
        UserNotification.user_id == user_id, UserNotification.read_at.is_(None)
    )
    if notification_id is not None:
        query = query.where(UserNotification.id == notification_id)
    session.execute(query.values(read_at=datetime.now(UTC)))
    session.commit()


# --- Vòng lập lịch -----------------------------------------------------------------------


def run_notification_cycle(
    now: datetime | None = None, session_factory: sessionmaker[Session] | None = None
) -> NotificationRun:
    """Một lượt: chuông nấu đến hạn, nhắc bữa, nhắc tuần, tin mới. An toàn khi chạy lặp."""
    from app.db.session import SessionLocal
    from app.modules.cooking.service import dispatch_due_timers

    factory = session_factory or SessionLocal
    now = _utc(now)
    run = NotificationRun()
    run.cook_timers = dispatch_due_timers(now, factory)
    steps = (
        ("meal_reminders", send_meal_reminders),
        ("weekly_reminders", send_weekly_plan_reminders),
    )
    for field, step in steps:
        with factory() as session:
            try:
                setattr(run, field, step(session, now))
            except Exception as exc:  # Một bước lỗi không chặn các bước còn lại.
                session.rollback()
                logger.error("Notification step %s failed (%s).", field, type(exc).__name__)
    with factory() as session:
        try:
            announce_new_articles(session, now)
            run.announcements = deliver_announcements(session, now)
            session.execute(
                delete(UserNotification).where(
                    UserNotification.created_at < now - KEEP_NOTIFICATIONS
                )
            )
            session.commit()
        except Exception as exc:
            session.rollback()
            logger.error("Announcement delivery failed (%s).", type(exc).__name__)
    return run


async def run_notification_worker() -> None:
    import asyncio

    while True:
        try:
            await asyncio.to_thread(run_notification_cycle)
        except Exception as exc:
            logger.error("Notification cycle failed (%s).", type(exc).__name__)
        await asyncio.sleep(60)
