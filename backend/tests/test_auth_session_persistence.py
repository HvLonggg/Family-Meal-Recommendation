"""Đăng nhập bền: cookie có Max-Age, gia hạn sliding, ân hạn khi làm mới đồng thời, đăng xuất."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import Response
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

import app.modules.auth.router as auth_router
from app.core.config import get_settings
from app.modules.auth.models import RefreshSession, User
from app.modules.auth.security import token_digest
from app.modules.auth.service import (
    InvalidTokenError,
    create_session_tokens,
    revoke_refresh_token,
    rotate_refresh_token,
    utc_now,
)
from tests.helpers import PASSWORD, register_and_login

EMAIL = "ben.vung@example.com"
COOKIE = auth_router.REFRESH_COOKIE_NAME
REFRESH_URL = "/api/v1/auth/refresh"
SIX_MONTHS = 180 * 24 * 60 * 60


def _user(session: Session) -> User:
    user = session.scalar(select(User).where(User.email == EMAIL))
    assert user is not None
    return user


def _record(session: Session, raw_token: str) -> RefreshSession:
    record = session.scalar(
        select(RefreshSession).where(RefreshSession.token_hash == token_digest(raw_token))
    )
    assert record is not None
    return record


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _age_rotation(session: Session, raw_token: str, seconds: int) -> None:
    """Giả lập token đã được xoay vòng từ `seconds` giây trước."""
    record = _record(session, raw_token)
    assert record.revoked_at is not None
    record.revoked_at = utc_now() - timedelta(seconds=seconds)
    record.expires_at = record.revoked_at
    session.commit()


def _refresh_with(client: TestClient, raw_token: str) -> Any:
    """Gửi /auth/refresh kèm đúng cookie này (giả lập tab/thiết bị giữ bản cookie cũ)."""
    return client.post(REFRESH_URL, headers={"Cookie": f"{COOKIE}={raw_token}"})


def _login_cookie(client: TestClient) -> str:
    register_and_login(client, EMAIL)
    token = client.cookies.get(COOKIE)
    assert token
    return token


def test_default_refresh_lifetime_is_six_months() -> None:
    settings = get_settings()
    assert settings.refresh_token_expire_days == 180
    assert settings.refresh_reuse_grace_seconds == 120


def test_refresh_cookie_is_persistent_and_secure_in_production(monkeypatch: Any) -> None:
    fake = SimpleNamespace(
        refresh_token_expire_days=180, secure_cookies=True, api_v1_prefix="/api/v1"
    )
    monkeypatch.setattr(auth_router, "get_settings", lambda: fake)
    response = Response()
    auth_router.set_refresh_cookie(response, "abc")
    cookie = response.headers["set-cookie"].lower()
    assert f"max-age={SIX_MONTHS}" in cookie
    assert "expires=" in cookie
    assert "secure" in cookie
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "path=/api/v1/auth" in cookie


def test_refresh_renews_the_cookie_lifetime_sliding(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    old = _login_cookie(client)
    with database_session_factory() as session:
        # Phiên sắp hết hạn (còn 5 ngày): dùng app thì được gia hạn đủ 180 ngày.
        record = _record(session, old)
        record.expires_at = utc_now() + timedelta(days=5)
        session.commit()

    refreshed = _refresh_with(client, old)
    assert refreshed.status_code == 200
    assert f"max-age={SIX_MONTHS}" in refreshed.headers["set-cookie"].lower()
    new = client.cookies.get(COOKIE)
    assert new and new != old
    with database_session_factory() as session:
        remaining = _as_utc(_record(session, new).expires_at) - utc_now()
        assert timedelta(days=179, hours=23) < remaining <= timedelta(days=180)


def test_legacy_session_cookie_login_becomes_persistent_after_refresh(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    old = _login_cookie(client)
    with database_session_factory() as session:
        record = _record(session, old)
        record.remembered = False
        record.expires_at = utc_now() + timedelta(hours=3)
        session.commit()

    refreshed = _refresh_with(client, old)
    assert refreshed.status_code == 200
    assert f"max-age={SIX_MONTHS}" in refreshed.headers["set-cookie"].lower()
    with database_session_factory() as session:
        created = _record(session, client.cookies.get(COOKIE) or "")
        assert created.remembered is True


def test_concurrent_refresh_with_the_same_cookie_keeps_both_callers_signed_in(
    client: TestClient,
) -> None:
    old = _login_cookie(client)

    first = _refresh_with(client, old)
    # Tab thứ hai gửi nốt cookie cũ khi yêu cầu đầu vừa xoay xong: không bị đăng xuất.
    second = _refresh_with(client, old)
    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["user"]["email"] == EMAIL
    assert second.json()["access_token"]
    assert f"max-age={SIX_MONTHS}" in second.headers["set-cookie"].lower()

    # Cả hai cookie mới đều dùng tiếp được.
    assert _refresh_with(client, client.cookies.get(COOKIE) or "").status_code == 200


def test_refresh_after_a_lost_response_recovers_within_the_grace_window(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    old = _login_cookie(client)
    assert _refresh_with(client, old).status_code == 200  # máy chủ xoay xong, phản hồi bị mất

    with database_session_factory() as session:
        _age_rotation(session, old, seconds=60)
    retried = _refresh_with(client, old)
    assert retried.status_code == 200


def test_reuse_beyond_the_grace_window_is_rejected_and_revokes_the_family(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    old = _login_cookie(client)
    assert _refresh_with(client, old).status_code == 200
    newest = client.cookies.get(COOKIE) or ""

    with database_session_factory() as session:
        _age_rotation(session, old, seconds=600)
    assert _refresh_with(client, old).status_code == 401
    # Kẻ giữ token mới của chuỗi bị đánh cắp cũng bị đăng xuất.
    assert _refresh_with(client, newest).status_code == 401


def test_grace_window_can_be_disabled(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BEP_VIET_REFRESH_REUSE_GRACE_SECONDS", "0")
    get_settings.cache_clear()
    old = _login_cookie(client)
    assert _refresh_with(client, old).status_code == 200
    assert _refresh_with(client, old).status_code == 401


def test_logout_revokes_the_whole_family_and_blocks_grace_replay(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    old = _login_cookie(client)
    assert _refresh_with(client, old).status_code == 200
    newest = client.cookies.get(COOKIE) or ""

    logout = client.post("/api/v1/auth/logout", headers={"Cookie": f"{COOKIE}={newest}"})
    assert logout.status_code == 200
    cleared = logout.headers["set-cookie"].lower()
    assert f"{COOKIE}=" in cleared and "max-age=0" in cleared

    # Cookie cũ vừa xoay (còn trong ân hạn) cũng không "sống lại" được sau khi đăng xuất.
    assert _refresh_with(client, old).status_code == 401
    assert _refresh_with(client, newest).status_code == 401
    with database_session_factory() as session:
        family = session.scalars(
            select(RefreshSession).where(
                RefreshSession.family_id == _record(session, old).family_id
            )
        ).all()
        assert family and all(item.revoked_at is not None for item in family)


def test_logout_keeps_other_devices_signed_in(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    laptop = _login_cookie(client)
    with database_session_factory() as session:
        phone = create_session_tokens(session, _user(session))

    assert (
        client.post("/api/v1/auth/logout", headers={"Cookie": f"{COOKIE}={laptop}"}).status_code
        == 200
    )
    assert _refresh_with(client, laptop).status_code == 401
    assert _refresh_with(client, phone.refresh_token).status_code == 200


def test_password_change_revokes_sessions_even_inside_the_grace_window(
    client: TestClient,
) -> None:
    with_token = register_and_login(client, EMAIL)
    old = client.cookies.get(COOKIE) or ""
    assert _refresh_with(client, old).status_code == 200
    newest = client.cookies.get(COOKIE) or ""

    changed = client.post(
        "/api/v1/auth/change-password",
        headers=with_token,
        json={"current_password": PASSWORD, "new_password": "New-Test-Only-No-Login-2026!"},
    )
    assert changed.status_code == 200
    # Cookie vừa xoay (còn trong ân hạn) và cookie mới đều bị thu hồi cùng lúc.
    assert _refresh_with(client, old).status_code == 401
    assert _refresh_with(client, newest).status_code == 401


def test_service_replay_inside_grace_creates_a_sibling_in_the_same_family(
    client: TestClient, database_session_factory: sessionmaker[Session]
) -> None:
    register_and_login(client, EMAIL)
    with database_session_factory() as session:
        user = _user(session)
        first = create_session_tokens(session, user)
        _, second = rotate_refresh_token(session, first.refresh_token)
        _, sibling = rotate_refresh_token(session, first.refresh_token)
        family = _record(session, first.refresh_token).family_id
        assert _record(session, second.refresh_token).family_id == family
        assert _record(session, sibling.refresh_token).family_id == family
        assert second.refresh_token != sibling.refresh_token

        revoke_refresh_token(session, sibling.refresh_token)
        with pytest.raises(InvalidTokenError):
            rotate_refresh_token(session, second.refresh_token)
