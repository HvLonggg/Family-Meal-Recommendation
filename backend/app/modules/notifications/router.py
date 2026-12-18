from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import get_db_session
from app.modules.auth.dependencies import get_current_user, require_admin
from app.modules.auth.models import User
from app.modules.notifications import service
from app.modules.notifications.models import Announcement
from app.modules.reminders.router import require_cron_secret

router = APIRouter()

DbSession = Annotated[Session, Depends(get_db_session)]
CurrentUser = Annotated[User, Depends(get_current_user)]
AdminUser = Annotated[User, Depends(require_admin)]


class NotificationItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    kind: str
    title: str
    body: str
    url: str
    created_at: datetime
    read_at: datetime | None


class NotificationList(BaseModel):
    data: list[NotificationItem]
    unread: int


class AnnouncementIn(BaseModel):
    kind: Literal["update", "article"] = "update"
    title: str = Field(min_length=3, max_length=120)
    body: str = Field(min_length=3, max_length=400)
    url: str = Field(default="/", max_length=300)

    @field_validator("url")
    @classmethod
    def internal_url(cls, value: str) -> str:
        value = value.strip() or "/"
        if not value.startswith("/") or value.startswith("//") or "\\" in value:
            raise ValueError("Chỉ dùng đường dẫn nội bộ của Bếp Việt, ví dụ /articles/ten-bai.")
        return value

    @field_validator("title", "body")
    @classmethod
    def clean(cls, value: str) -> str:
        return " ".join(value.split())


class AnnouncementOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    kind: str
    title: str
    body: str
    url: str
    published_at: datetime
    delivered_at: datetime | None


@router.get("/notifications", response_model=NotificationList, summary="My notification inbox")
def my_notifications(
    session: DbSession,
    current_user: CurrentUser,
    limit: Annotated[int, Query(ge=1, le=50)] = 30,
) -> NotificationList:
    items, unread = service.list_notifications(session, current_user.id, limit=limit)
    return NotificationList(
        data=[NotificationItem.model_validate(item) for item in items], unread=unread
    )


@router.post(
    "/notifications/{notification_id}/read",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Mark one notification as read",
)
def read_notification(
    notification_id: UUID, session: DbSession, current_user: CurrentUser
) -> Response:
    service.mark_read(session, current_user.id, notification_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/notifications/read-all",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Mark every notification as read",
)
def read_all_notifications(session: DbSession, current_user: CurrentUser) -> Response:
    service.mark_read(session, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/admin/announcements",
    response_model=list[AnnouncementOut],
    summary="Recent announcements (admin)",
)
def list_announcements(session: DbSession, _: AdminUser) -> list[AnnouncementOut]:
    rows = session.scalars(
        select(Announcement).order_by(Announcement.published_at.desc()).limit(30)
    ).all()
    return [AnnouncementOut.model_validate(row) for row in rows]


@router.post(
    "/admin/announcements",
    response_model=AnnouncementOut,
    status_code=status.HTTP_201_CREATED,
    summary="Publish an app update or news announcement to every user (admin)",
)
def create_announcement(
    payload: AnnouncementIn, session: DbSession, admin: AdminUser
) -> AnnouncementOut:
    announcement = service.publish_announcement(
        session,
        kind=payload.kind,
        title=payload.title,
        body=payload.body,
        url=payload.url,
        created_by=admin.id,
    )
    return AnnouncementOut.model_validate(announcement)


@router.post(
    "/internal/notifications/dispatch",
    response_model=service.NotificationRun,
    dependencies=[Depends(require_cron_secret)],
    include_in_schema=False,
)
def dispatch_notifications() -> service.NotificationRun:
    """GitHub Actions gọi định kỳ: chạy bù khi máy chủ vừa ngủ dậy (Render Free)."""
    return service.run_notification_cycle()
