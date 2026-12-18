import asyncio
import base64
import contextlib
import hashlib
import logging
import re
import smtplib
import socket
import ssl
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from email.message import EmailMessage
from html import escape
from pathlib import Path
from urllib.parse import quote, urljoin
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.modules.auth.models import SecurityEmailOutbox

logger = logging.getLogger("bep_viet.auth.email")


class EmailDeliveryError(Exception):
    """Raised when the configured email service cannot accept a message."""


GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
GMAIL_DISCOVERY_URL = "https://gmail.googleapis.com/$discovery/rest?version=v1"
GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send"
EMAIL_LOGO_CID = "bep-viet-logo"
EMAIL_LOGO_PATH = Path(__file__).resolve().parents[2] / "assets" / "bep-viet-email-logo.png"
DEFAULT_PREHEADER = "Thông tin mới từ Bếp Việt."
SAFE_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")

_gmail_token_lock = threading.Lock()
_gmail_access_token: tuple[str, float, frozenset[str]] | None = None


def _send_message(
    *,
    recipient: str,
    subject: str,
    text: str,
    html: str,
    reply_to: str | None = None,
    inline_images: list[tuple[str, bytes, str, str]] | None = None,
    preheader: str = DEFAULT_PREHEADER,
    headers: dict[str, str] | None = None,
) -> None:
    settings = get_settings()
    if not settings.email_enabled:
        raise EmailDeliveryError("Email delivery credentials are not configured.")

    sender = settings.email_from_address
    assert sender is not None

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = f"{settings.email_from_name} <{sender}>"
    message["To"] = recipient
    if reply_to:
        message["Reply-To"] = reply_to
    for header_name, header_value in (headers or {}).items():
        message[header_name] = header_value
    message.set_content(_branded_plain_text(text, settings.support_email))
    message.add_alternative(
        _branded_html(html, settings.support_email, preheader=preheader), subtype="html"
    )
    html_part = message.get_body(preferencelist=("html",))
    if html_part is None:
        raise EmailDeliveryError("Bếp Việt email template could not be prepared.")
    try:
        html_part.add_related(
            EMAIL_LOGO_PATH.read_bytes(),
            maintype="image",
            subtype="png",
            cid=f"<{EMAIL_LOGO_CID}>",
            disposition="inline",
        )
    except OSError as exc:
        raise EmailDeliveryError("Bếp Việt email logo is not available.") from exc
    for content_id, image_data, content_type, filename in inline_images or []:
        maintype, subtype = content_type.split("/", maxsplit=1)
        html_part.add_related(
            image_data,
            maintype=maintype,
            subtype=subtype,
            cid=f"<{content_id}>",
            filename=filename,
            disposition="inline",
        )

    if settings.email_delivery_provider == "gmail_api":
        _with_retries(_send_via_gmail_api, message)
    else:
        _with_retries(_send_via_smtp, message)


MEAL_LABELS = {"breakfast": "bữa sáng", "lunch": "bữa trưa", "dinner": "bữa tối"}


def describe_delivery_error(exc: BaseException) -> str:
    """Lý do gửi email thất bại, dễ hiểu cho quản trị viên (không chứa thông tin bí mật)."""
    cause = exc.__cause__ or exc
    detail = str(exc)
    if isinstance(cause, smtplib.SMTPAuthenticationError):
        reason = "Gmail từ chối đăng nhập SMTP: mật khẩu ứng dụng sai hoặc đã bị thu hồi"
    elif isinstance(cause, smtplib.SMTPRecipientsRefused) or "refused the message" in detail:
        reason = "Máy chủ email từ chối địa chỉ người nhận hoặc nội dung thư"
    elif isinstance(cause, smtplib.SMTPDataError) and cause.smtp_code == 552:
        reason = "Thư vượt dung lượng cho phép"
    elif isinstance(cause, smtplib.SMTPDataError | smtplib.SMTPSenderRefused) and str(
        cause.smtp_code
    ).startswith("4"):
        reason = "Gmail tạm giới hạn số thư gửi; hãy thử lại sau ít phút"
    elif isinstance(cause, httpx.HTTPStatusError):
        response_status = cause.response.status_code
        if response_status == 429:
            reason = "Gmail API đang giới hạn yêu cầu; hệ thống sẽ thử lại sau ít phút"
        elif 500 <= response_status < 600:
            reason = "Gmail API đang tạm thời gặp sự cố; hãy thử lại sau ít phút"
        elif "OAuth token refresh failed" in detail or response_status in {400, 401, 403}:
            reason = (
                "Quyền Gmail API không hợp lệ hoặc đã hết hạn; hãy kiểm tra OAuth "
                "và quyền gmail.send"
            )
        else:
            reason = "Gmail API từ chối yêu cầu; hãy kiểm tra cấu hình và quyền gửi email"
    elif "gmail.send" in detail.casefold():
        reason = "Tài khoản Gmail chưa cấp quyền gmail.send; hãy cấp lại quyền gửi email"
    elif isinstance(cause, TimeoutError | OSError | httpx.TransportError):
        reason = "Không kết nối được máy chủ email (mạng hoặc hết thời gian chờ)"
    elif "OAuth token refresh failed" in detail:
        reason = "Token Gmail API hết hạn hoặc thiếu cấu hình; cần tạo lại refresh token"
    elif "not configured" in detail:
        reason = "Chưa cấu hình tài khoản gửi email"
    elif "logo" in detail or "template" in detail:
        reason = "Không dựng được nội dung email"
    else:
        reason = "Lỗi không xác định khi gửi email"
    return f"Email chưa gửi được: {reason}. Hãy kiểm tra rồi thử gửi lại."


def _branded_plain_text(content: str, support_email: str) -> str:
    settings_url = f"{str(get_settings().frontend_url).rstrip('/')}/account/settings"
    return (
        "BẾP VIỆT\nChọn món ngon, chăm bữa cơm nhà\n\n"
        f"{content.strip()}\n\n"
        "—\nEmail được gửi tự động bởi Bếp Việt.\n"
        f"Quản lý thông báo: {settings_url}\n"
        f"Hỗ trợ: {support_email}"
    )


# Responsive + chống client tự đảo màu: thẻ nội dung luôn nền sáng (chữ đậm, ảnh món giữ màu),
# chỉ nền ngoài và khoảng đệm co lại trên màn hình hẹp.
EMAIL_HEAD_STYLE = (
    "<style>"
    "body{margin:0!important;padding:0!important;-webkit-text-size-adjust:100%}"
    "a{color:#9d3e2d}"
    "@media only screen and (max-width:620px){"
    ".bv-outer{padding:12px 8px!important}"
    ".bv-pad{padding-left:18px!important;padding-right:18px!important}"
    ".bv-logo{width:56px!important;height:56px!important}"
    "h1{font-size:22px!important}"
    "}"
    "</style>"
)


def _branded_html(content: str, support_email: str, preheader: str = DEFAULT_PREHEADER) -> str:
    safe_support_email = escape(support_email, quote=True)
    settings_url = escape(f"{str(get_settings().frontend_url).rstrip('/')}/account/settings")
    year = datetime.now(UTC).year
    return (
        "<!doctype html><html lang='vi' dir='ltr'><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1.0'>"
        "<meta http-equiv='X-UA-Compatible' content='IE=edge'>"
        # Giữ bảng màu sáng: ứng dụng mail ở chế độ tối không tự đảo màu ảnh món và nền thẻ.
        "<meta name='color-scheme' content='light only'>"
        "<meta name='supported-color-schemes' content='light only'>"
        f"<title>Bếp Việt</title>{EMAIL_HEAD_STYLE}</head>"
        "<body style='margin:0;padding:0;background:#f5f0e8;"
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,Helvetica,'
        "sans-serif;color:#35251f'>"
        # Dòng xem trước trong hộp thư; khoảng trắng phía sau để thân thư không lọt vào.
        "<div style='display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all'>"
        f"{escape(preheader)}{'&#8199;&#65279;&#847; ' * 40}</div>"
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;background:#f5f0e8;border-collapse:collapse'>"
        "<tr><td class='bv-outer' align='center' style='padding:28px 14px'>"
        "<table role='article' aria-roledescription='email' aria-label='Bếp Việt' width='600' "
        "cellspacing='0' cellpadding='0' "
        "style='width:100%;max-width:600px;background:#ffffff;border:1px solid #eadfd2;"
        "border-radius:18px;border-collapse:separate;overflow:hidden'>"
        "<tr><td style='height:4px;line-height:4px;font-size:0;background:#b43b2c'>&nbsp;</td></tr>"
        "<tr><td class='bv-pad' style='padding:18px 26px;background:#fffaf3;"
        "border-bottom:1px solid #eee3d7'>"
        "<table role='presentation' cellspacing='0' cellpadding='0' "
        "style='border-collapse:collapse'>"
        "<tr><td valign='middle' style='padding-right:14px'>"
        f"<img class='bv-logo' src='cid:{EMAIL_LOGO_CID}' width='64' height='64' "
        "alt='Bếp Việt' style='display:block;width:64px;height:64px;object-fit:contain;border:0'>"
        "</td><td valign='middle'>"
        "<div style='font-size:21px;font-weight:700;letter-spacing:.2px;color:#762b21'>"
        "Bếp Việt</div>"
        "<div style='margin-top:4px;font-size:13px;line-height:1.5;color:#76675d'>"
        "Chọn món ngon, chăm bữa cơm nhà</div>"
        "</td></tr></table></td></tr>"
        "<tr><td class='bv-pad' style='padding:30px 28px 28px;line-height:1.7;font-size:15px;"
        f"color:#35251f'>{content}</td></tr>"
        "<tr><td class='bv-pad' style='padding:18px 28px 22px;background:#fbf8f3;"
        "border-top:1px solid #eee3d7;font-size:12px;line-height:1.7;color:#76675d'>"
        "Email được gửi tự động bởi Bếp Việt. Cần hỗ trợ? Liên hệ "
        f"<a href='mailto:{safe_support_email}' style='color:#9d3e2d;text-decoration:none'>"
        f"{safe_support_email}</a>.<br>"
        f"<a href='{settings_url}' style='color:#9d3e2d;text-decoration:underline'>"
        "Quản lý thông báo</a> trong Cài đặt tài khoản."
        f"<div style='margin-top:8px;color:#9a8b80'>© {year} Bếp Việt</div>"
        "</td></tr></table></td></tr></table></body></html>"
    )


SEND_ATTEMPTS = 3
# Mạng rất yếu vẫn đạt khoảng 16 KB/s; quá hạn này thì cắt kết nối thay vì treo mãi.
MIN_SEND_DEADLINE_SECONDS = 60
SLOW_UPLOAD_BYTES_PER_SECOND = 16_000


def _is_transient(exc: BaseException) -> bool:
    """Retry lỗi mạng, SMTP 4xx và Gmail API 429/5xx; lỗi xác thực không retry."""
    cause = exc.__cause__ or exc
    if isinstance(cause, smtplib.SMTPAuthenticationError | smtplib.SMTPRecipientsRefused):
        return False
    if isinstance(cause, smtplib.SMTPServerDisconnected):
        return True
    if isinstance(cause, smtplib.SMTPResponseException):
        return 400 <= cause.smtp_code < 500
    if isinstance(cause, httpx.HTTPStatusError):
        response_status = cause.response.status_code
        return response_status == 429 or 500 <= response_status < 600
    return isinstance(cause, OSError | httpx.TransportError)


def _probe_smtp() -> None:
    settings = get_settings()
    host = settings.email_smtp_host
    username = settings.email_smtp_username
    password = settings.email_smtp_password
    assert host is not None and username is not None and password is not None

    context = ssl.create_default_context()
    smtp = (
        smtplib.SMTP_SSL(
            host,
            settings.email_smtp_port,
            timeout=min(settings.email_timeout_seconds, 5),
            context=context,
        )
        if settings.email_use_ssl
        else smtplib.SMTP(
            host, settings.email_smtp_port, timeout=min(settings.email_timeout_seconds, 5)
        )
    )
    try:
        smtp.ehlo()
        if settings.email_starttls and not settings.email_use_ssl:
            smtp.starttls(context=context)
            smtp.ehlo()
        smtp.login(username, password.get_secret_value().replace(" ", ""))
        smtp.noop()
    finally:
        with contextlib.suppress(OSError, smtplib.SMTPException):
            smtp.quit()


def email_delivery_status() -> tuple[bool, str, str]:
    """Check the configured provider without sending mail or exposing credentials."""
    settings = get_settings()
    provider = settings.email_delivery_provider
    if settings.app_env == "test":
        return True, provider, "ready"

    if provider == "smtp":
        if not settings.email_enabled:
            return False, provider, "smtp_unconfigured"
        try:
            _probe_smtp()
        except smtplib.SMTPAuthenticationError:
            logger.warning("SMTP delivery readiness probe was rejected by the provider.")
            return False, provider, "smtp_authorization"
        except (OSError, smtplib.SMTPException, ssl.SSLError):
            logger.warning("SMTP delivery readiness probe failed.")
            return False, provider, "smtp_unreachable"
        return True, provider, "ready"

    if not settings.email_enabled:
        return False, provider, "gmail_api_unconfigured"
    try:
        timeout = min(settings.email_timeout_seconds, 5)
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            _gmail_api_access_token(client)
            response = client.get(GMAIL_DISCOVERY_URL)
            if response.is_success:
                return True, provider, "ready"
            if response.status_code in {401, 403}:
                return False, provider, "gmail_api_authorization"
            if response.status_code == 429:
                return False, provider, "gmail_api_rate_limited"
            if 500 <= response.status_code < 600:
                return False, provider, "gmail_api_temporarily_unavailable"
            return False, provider, "gmail_api_unreachable"
    except EmailDeliveryError as exc:
        cause = exc.__cause__
        if isinstance(cause, httpx.HTTPStatusError):
            if cause.response.status_code in {400, 401, 403}:
                return False, provider, "gmail_api_authorization"
            if cause.response.status_code == 429:
                return False, provider, "gmail_api_rate_limited"
            if 500 <= cause.response.status_code < 600:
                return False, provider, "gmail_api_temporarily_unavailable"
        elif "OAuth token refresh failed" in str(exc) or "gmail.send" in str(exc).casefold():
            return False, provider, "gmail_api_authorization"
        logger.warning("Gmail API delivery readiness probe failed.")
        return False, provider, "gmail_api_unreachable"
    except httpx.HTTPError:
        logger.warning("Gmail API delivery readiness probe failed.")
        return False, provider, "gmail_api_unreachable"
    except (ValueError, KeyError):
        logger.warning("Gmail API returned an invalid authorization response.")
        return False, provider, "gmail_api_authorization"


def _with_retries(send: Callable[[EmailMessage], None], message: EmailMessage) -> None:
    for attempt in range(1, SEND_ATTEMPTS + 1):
        try:
            send(message)
            return
        except EmailDeliveryError as exc:
            if attempt == SEND_ATTEMPTS or not _is_transient(exc):
                raise
            cause = exc.__cause__ or exc
            http_status = (
                cause.response.status_code if isinstance(cause, httpx.HTTPStatusError) else ""
            )
            logger.warning(
                "Email send attempt %s/%s failed (%s HTTP %s SMTP %s); retrying.",
                attempt,
                SEND_ATTEMPTS,
                type(cause).__name__,
                http_status,
                getattr(cause, "smtp_code", ""),
            )
            time.sleep(2 * attempt)


def _abort_smtp(smtp: smtplib.SMTP) -> None:
    sock = smtp.sock
    if sock is not None:
        with contextlib.suppress(OSError):
            sock.shutdown(socket.SHUT_RDWR)


def _send_via_smtp(message: EmailMessage) -> None:
    settings = get_settings()
    host = settings.email_smtp_host
    username = settings.email_smtp_username
    password = settings.email_smtp_password
    assert host is not None and username is not None and password is not None

    context = ssl.create_default_context()
    try:
        smtp = (
            smtplib.SMTP_SSL(
                host,
                settings.email_smtp_port,
                timeout=settings.email_timeout_seconds,
                context=context,
            )
            if settings.email_use_ssl
            else smtplib.SMTP(
                host, settings.email_smtp_port, timeout=settings.email_timeout_seconds
            )
        )
        # Với TLS, timeout của socket chỉ tính cho từng gói nhỏ: mạng yếu có thể kéo dài
        # việc tải thư mãi mãi. Hẹn giờ cắt kết nối để luôn có kết quả trong thời hạn.
        deadline = max(
            MIN_SEND_DEADLINE_SECONDS, len(message.as_bytes()) / SLOW_UPLOAD_BYTES_PER_SECOND
        )
        watchdog = threading.Timer(deadline, _abort_smtp, args=(smtp,))
        watchdog.daemon = True
        watchdog.start()
        try:
            with smtp:
                if settings.email_starttls and not settings.email_use_ssl:
                    smtp.starttls(context=context)
                    smtp.ehlo()
                smtp.login(username, password.get_secret_value().replace(" ", ""))
                refused = smtp.send_message(message)
                if refused:
                    raise EmailDeliveryError("SMTP refused the message.")
        finally:
            watchdog.cancel()
    except EmailDeliveryError:
        raise
    except (OSError, smtplib.SMTPException) as exc:
        raise EmailDeliveryError("SMTP delivery failed.") from exc


def _gmail_api_access_token(client: httpx.Client) -> str:
    """Exchange the long-lived refresh token for a short-lived access token, cached in memory."""
    global _gmail_access_token
    with _gmail_token_lock:
        if _gmail_access_token and _gmail_access_token[1] > time.monotonic():
            if GMAIL_SEND_SCOPE not in _gmail_access_token[2]:
                raise EmailDeliveryError("Gmail OAuth token is missing the gmail.send permission.")
            return _gmail_access_token[0]

        settings = get_settings()
        client_secret = settings.email_gmail_client_secret
        refresh_token = settings.email_gmail_refresh_token
        assert client_secret is not None and refresh_token is not None
        response = client.post(
            GOOGLE_TOKEN_URL,
            data={
                "grant_type": "refresh_token",
                "client_id": settings.email_gmail_client_id,
                "client_secret": client_secret.get_secret_value(),
                "refresh_token": refresh_token.get_secret_value(),
            },
        )
        if response.status_code != 200:
            # Google returns e.g. "invalid_grant" when the refresh token was revoked or expired.
            try:
                error = response.json().get("error", "unknown") if response.content else "unknown"
            except ValueError:
                error = "unknown"
            status_error = httpx.HTTPStatusError(
                f"Gmail OAuth token endpoint returned HTTP {response.status_code}.",
                request=response.request,
                response=response,
            )
            raise EmailDeliveryError(
                f"Gmail OAuth token refresh failed: {error}."
            ) from status_error
        payload = response.json()
        token = str(payload["access_token"])
        expires_in = int(payload.get("expires_in", 3600))
        # Google may omit `scope` on refresh when it matches the original grant.
        # The refresh-token setup flow already verifies gmail.send at consent time.
        scopes = frozenset(str(payload.get("scope", GMAIL_SEND_SCOPE)).split())
        if GMAIL_SEND_SCOPE not in scopes:
            raise EmailDeliveryError("Gmail OAuth token is missing the gmail.send permission.")
        _gmail_access_token = (
            token,
            time.monotonic() + max(expires_in - 60, 0),
            scopes,
        )
        return token


def _send_via_gmail_api(message: EmailMessage) -> None:
    global _gmail_access_token
    raw = base64.urlsafe_b64encode(message.as_bytes()).decode("ascii")
    try:
        timeout = get_settings().email_timeout_seconds
        # Thư có ảnh vài MB cần thêm thời gian tải lên trên mạng chậm.
        write_timeout = max(timeout, len(message.as_bytes()) / 64_000)
        with httpx.Client(timeout=httpx.Timeout(timeout, write=write_timeout)) as client:
            for auth_attempt in range(2):
                token = _gmail_api_access_token(client)
                response = client.post(
                    GMAIL_SEND_URL,
                    headers={"Authorization": f"Bearer {token}"},
                    json={"raw": raw},
                )
                if response.status_code != 401 or auth_attempt == 1:
                    break
                with _gmail_token_lock:
                    _gmail_access_token = None
            if response.status_code != 200:
                status_error = httpx.HTTPStatusError(
                    f"Gmail API returned HTTP {response.status_code}.",
                    request=response.request,
                    response=response,
                )
                raise EmailDeliveryError(
                    f"Gmail API refused the message (HTTP {response.status_code})."
                ) from status_error
    except EmailDeliveryError:
        raise
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise EmailDeliveryError("Gmail API delivery failed.") from exc


def send_verification_email(*, recipient: str, code: str, purpose: str) -> None:
    settings = get_settings()
    purpose_text = {
        "registration": "hoàn tất đăng ký",
        "email_change": "xác nhận email mới cho tài khoản",
        "account_delete": "xác nhận xóa vĩnh viễn tài khoản",
    }.get(purpose, "đặt lại mật khẩu")
    safe_code = escape(code)
    safe_purpose = escape(purpose_text)
    validity = settings.email_otp_expire_minutes
    _send_message(
        recipient=recipient,
        subject="Mã xác thực tài khoản | Bếp Việt",
        text=(
            f"Mã xác thực của bạn: {code}\n"
            f"Mã dùng để {purpose_text}, có hiệu lực trong {validity} phút.\n"
            "Mỗi mã chỉ sử dụng một lần. Nếu bạn không yêu cầu mã này, hãy bỏ qua email. "
            "Không chia sẻ mã với bất kỳ ai."
        ),
        html=(
            "<p style='margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1.2px;"
            "color:#a74735'>XÁC THỰC TÀI KHOẢN</p>"
            "<h1 style='margin:0 0 14px;font-size:25px;line-height:1.3;color:#35251f'>"
            "Mã xác thực của bạn</h1>"
            "<p style='margin:0 0 20px;color:#65574f'>"
            f"Bếp Việt nhận được yêu cầu để {safe_purpose}.</p>"
            "<div style='padding:18px 20px;text-align:center;border:1px solid #f0dfcf;"
            "border-radius:14px;background:#fffaf3'>"
            "<span style='font-size:32px;font-weight:700;letter-spacing:10px;color:#8f3025'>"
            f"{safe_code}</span>"
            "</div>"
            f"<p style='margin:18px 0 8px;color:#65574f'>Mã có hiệu lực trong "
            f"<strong>{validity} phút</strong> và chỉ sử dụng một lần.</p>"
            "<p style='margin:0;padding:13px 15px;border-radius:10px;background:#f7f3ed;"
            "font-size:13px;color:#76675d'>Nếu bạn không yêu cầu mã này, hãy bỏ qua email. "
            "Vì an toàn, Bếp Việt sẽ không bao giờ yêu cầu bạn chia sẻ mã xác thực.</p>"
        ),
    )


VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")

# Sự kiện bảo mật: (tiêu đề, nội dung, cảnh báo "không phải bạn?", hành động khi không phải bạn).
# "recover": nút đặt lại mật khẩu; "support": nút liên hệ hỗ trợ; None: không cần nút.
SECURITY_EVENTS: dict[str, tuple[str, str, str | None, str | None]] = {
    "registration": (
        "Chào mừng bạn đến với Bếp Việt",
        "Tài khoản Bếp Việt của bạn đã được tạo thành công. Chúc bạn có những bữa cơm ngon "
        "và trải nghiệm thật hữu ích cùng Bếp Việt. "
        "Mỗi tối Chủ nhật lúc 21:00 (giờ Việt Nam) Bếp Việt sẽ gửi email nhắc bạn lên kế "
        "hoạch bữa ăn cho tuần mới; bạn có thể tắt nhắc này bất cứ lúc nào trong Cài đặt "
        "tài khoản.",
        None,
        None,
    ),
    "password_reset": (
        "Mật khẩu Bếp Việt đã được đặt lại",
        "Mật khẩu tài khoản Bếp Việt vừa được đặt lại sau khi xác minh email. "
        "Các phiên đăng nhập cũ đã được đăng xuất để bảo vệ tài khoản.",
        "Nếu bạn không thực hiện thao tác này, hãy đặt lại mật khẩu ngay "
        "và liên hệ bộ phận hỗ trợ.",
        "recover",
    ),
    "email_change": (
        "Email đăng nhập Bếp Việt đã thay đổi",
        "Email đăng nhập tài khoản Bếp Việt vừa được đổi sang một địa chỉ mới sau khi "
        "xác minh mã. Từ nay bạn sẽ đăng nhập và nhận thông báo bằng email mới; "
        "địa chỉ này sẽ không nhận thêm email từ tài khoản.",
        "Nếu bạn không thực hiện thao tác này, hãy liên hệ bộ phận hỗ trợ ngay "
        "để khôi phục tài khoản.",
        "support",
    ),
    "email_change_new": (
        "Email này đã được liên kết với Bếp Việt",
        "Địa chỉ email này vừa được xác minh và trở thành email đăng nhập của một tài khoản "
        "Bếp Việt. Từ nay bạn dùng email này để đăng nhập, đặt lại mật khẩu và nhận thông báo.",
        "Nếu bạn không yêu cầu đổi email, hãy liên hệ bộ phận hỗ trợ để được kiểm tra.",
        "support",
    ),
    "password_change": (
        "Mật khẩu Bếp Việt đã thay đổi",
        "Mật khẩu tài khoản Bếp Việt vừa được thay đổi. Các phiên đăng nhập cũ đã được "
        "đăng xuất để bảo vệ tài khoản.",
        "Nếu bạn không thực hiện thao tác này, hãy đặt lại mật khẩu ngay "
        "và liên hệ bộ phận hỗ trợ.",
        "recover",
    ),
    "account_deleted": (
        "Tài khoản Bếp Việt đã được xóa",
        "Tài khoản Bếp Việt gắn với email này và dữ liệu cá nhân (kế hoạch bữa ăn, món yêu "
        "thích, lịch sử nấu) đã được xóa vĩnh viễn theo yêu cầu của bạn. Cảm ơn bạn đã đồng "
        "hành cùng Bếp Việt; bạn luôn có thể đăng ký lại bất cứ lúc nào.",
        "Nếu bạn không yêu cầu xóa tài khoản, hãy liên hệ bộ phận hỗ trợ ngay.",
        "support",
    ),
}


def format_vietnam_time(moment: datetime) -> str:
    """ "14:05, 18/12/2026 (giờ Việt Nam)"."""
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    local = moment.astimezone(VIETNAM_TZ)
    return f"{local:%H:%M}, {local:%d/%m/%Y} (giờ Việt Nam)"


def send_security_notification(
    *, recipient: str, event: str, occurred_at: datetime | None = None
) -> None:
    """Email bảo mật bắt buộc (không thể tắt): mỗi sự kiện một thư, có giờ Việt Nam."""
    message = SECURITY_EVENTS.get(event)
    if message is None:
        raise EmailDeliveryError("Unknown security email event.")
    subject, body, security_notice, recovery = message
    settings = get_settings()
    site_base = str(settings.frontend_url).rstrip("/")
    when = format_vietnam_time(occurred_at or datetime.now(UTC))
    if recovery == "recover":
        action_url, action_label = f"{site_base}/forgot-password", "Đặt lại mật khẩu"
    elif recovery == "support":
        subject_line = quote("Hỗ trợ bảo mật tài khoản Bếp Việt")
        action_url = f"mailto:{settings.support_email}?subject={subject_line}"
        action_label = "Liên hệ hỗ trợ"
    else:
        action_url, action_label = f"{site_base}/planner", "Bắt đầu lên thực đơn"

    plain_text = f"{body}\n\nThời gian: {when}\nTài khoản: {recipient}\n"
    if security_notice:
        plain_text += f"\nKhông phải bạn? {security_notice}\n{action_label}: {action_url}\n"
    elif event == "registration":
        plain_text += f"\n{action_label}: {action_url}\n"

    details = (
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;margin:20px 0 0;border-collapse:separate;border:1px solid #eee3d7;"
        "border-radius:12px;background:#fbf8f3;font-size:14px'>"
        "<tr><td style='padding:10px 16px 4px;color:#76675d'>Thời gian</td>"
        f"<td align='right' style='padding:10px 16px 4px;color:#35251f'>{escape(when)}</td></tr>"
        "<tr><td style='padding:4px 16px 10px;color:#76675d'>Tài khoản</td>"
        "<td align='right' style='padding:4px 16px 10px;color:#35251f;word-break:break-all'>"
        f"{escape(recipient)}</td></tr></table>"
    )
    notice = (
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;margin:20px 0 0;border-collapse:separate;border-radius:12px;"
        "background:#fff5ed;border:1px solid #f3d9c6'>"
        "<tr><td style='padding:16px 18px'>"
        "<div style='margin:0 0 6px;font-size:14px;font-weight:700;color:#82402f'>"
        "Không phải bạn?</div>"
        f"<div style='margin:0 0 14px;font-size:14px;line-height:1.6;color:#82402f'>"
        f"{escape(security_notice)}</div>"
        f"{_email_button(action_url, action_label)}"
        "</td></tr></table>"
        if security_notice
        else (
            f"<div style='margin:22px 0 0'>{_email_button(action_url, action_label)}</div>"
            if event == "registration"
            else ""
        )
    )
    eyebrow = "CHÀO MỪNG" if event == "registration" else "BẢO MẬT TÀI KHOẢN"
    _send_message(
        recipient=recipient,
        subject=f"{subject} | Bếp Việt",
        text=plain_text,
        preheader=f"{subject} lúc {when}."[:140],
        html=(
            "<p style='margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1.2px;"
            f"color:#a74735'>{eyebrow}</p>"
            "<h1 style='margin:0 0 14px;font-size:25px;line-height:1.3;color:#35251f'>"
            f"{escape(subject)}</h1>"
            f"<p style='margin:0;color:#65574f'>{escape(body)}</p>"
            f"{details}{notice}"
        ),
    )


def send_account_deleted_email(recipient: str) -> None:
    """Gửi ngay sau khi xóa tài khoản (không dùng hàng đợi vì dữ liệu người dùng đã bị xóa).
    Lỗi gửi chỉ được ghi log: tài khoản đã xóa xong, không thể thử lại sau."""
    try:
        send_security_notification(recipient=recipient, event="account_deleted")
    except EmailDeliveryError as exc:
        logger.warning("Account-deleted email failed (%s).", type(exc).__name__)


def send_support_ticket_notification(
    *,
    name: str,
    sender: str,
    topic_id: str,
    subject: str,
    body: str,
    created_at: datetime | None,
    reference: str,
) -> None:
    """Deliver a submitted support request to the configured Bếp Việt inbox."""
    settings = get_settings()
    topic_labels = {
        "general": "Câu hỏi chung",
        "account": "Tài khoản và đăng nhập",
        "recipe": "Công thức và nội dung",
        "planner": "Kế hoạch bữa ăn",
        "bug": "Báo lỗi ứng dụng",
        "partnership": "Hợp tác",
    }
    topic = topic_labels.get(topic_id, "Yêu cầu hỗ trợ")
    created_text = created_at.isoformat() if created_at else "Vừa gửi"
    safe = {
        "reference": escape(reference),
        "name": escape(name),
        "email": escape(sender),
        "topic": escape(topic),
        "subject": escape(subject),
        "message": escape(body).replace("\n", "<br>"),
        "created_at": escape(created_text),
    }
    _send_message(
        recipient=settings.support_email,
        reply_to=sender,
        subject=f"[{reference}] {subject}",
        text=(
            f"YÊU CẦU HỖ TRỢ BẾP VIỆT · {reference}\n\n"
            f"Người gửi: {name} <{sender}>\nChủ đề: {topic}\nTiêu đề: {subject}\n"
            f"Thời gian: {created_text}\n\n{body}\n\n"
            "Bạn có thể trả lời trực tiếp email này để phản hồi người gửi."
        ),
        html=(
            "<p style='margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1.2px;"
            "color:#a74735'>HỘP THƯ HỖ TRỢ</p>"
            "<h1 style='margin:0 0 18px;font-size:25px;line-height:1.3;color:#35251f'>"
            "Yêu cầu hỗ trợ mới</h1>"
            "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
            "style='width:100%;border-collapse:collapse;font-size:14px'>"
            f"<tr><td style='padding:7px 0;color:#76675d'>Mã yêu cầu</td>"
            "<td align='right' style='padding:7px 0;font-weight:700;color:#35251f'>"
            f"{safe['reference']}</td></tr>"
            f"<tr><td style='padding:7px 0;color:#76675d'>Người gửi</td>"
            "<td align='right' style='padding:7px 0;color:#35251f'>"
            f"{safe['name']} &lt;{safe['email']}&gt;</td></tr>"
            f"<tr><td style='padding:7px 0;color:#76675d'>Chủ đề</td>"
            f"<td align='right' style='padding:7px 0;color:#35251f'>{safe['topic']}</td></tr>"
            f"<tr><td style='padding:7px 0;color:#76675d'>Thời gian</td>"
            f"<td align='right' style='padding:7px 0;color:#35251f'>{safe['created_at']}</td></tr>"
            "</table>"
            f"<h2 style='margin:22px 0 10px;font-size:18px;color:#35251f'>{safe['subject']}</h2>"
            f"<div style='padding:16px;border:1px solid #eee3d7;border-radius:12px;"
            f"background:#fffaf3;line-height:1.7'>{safe['message']}</div>"
            "<p style='margin:18px 0 0;font-size:13px;color:#76675d'>"
            "Bạn có thể trả lời trực tiếp email này để phản hồi người gửi.</p>"
        ),
    )


def send_support_reply_email(
    *, recipient: str, recipient_name: str, subject: str, body: str, reference: str
) -> None:
    settings = get_settings()
    safe_name = escape(recipient_name)
    safe_reference = escape(reference)
    safe_subject = escape(subject)
    safe_body = escape(body).replace("\n", "<br>")
    support_email = settings.support_email
    _send_message(
        recipient=recipient,
        reply_to=support_email,
        subject=subject,
        text=f"Chào {recipient_name},\n\n{body}\n\nBếp Việt · {reference}",
        html=(
            "<p style='margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1.2px;"
            "color:#a74735'>PHẢN HỒI HỖ TRỢ</p>"
            f"<h1 style='margin:0 0 12px;font-size:24px;color:#35251f'>{safe_subject}</h1>"
            f"<p style='margin:0 0 18px;color:#65574f'>Chào {safe_name},</p>"
            f"<div style='line-height:1.75;color:#49382f'>{safe_body}</div>"
            f"<p style='margin:24px 0 0;color:#76675d;font-size:13px'>Mã yêu cầu: "
            f"<strong>{safe_reference}</strong></p>"
        ),
    )


def _fetch_public_image(normalized_path: str, max_bytes: int) -> tuple[bytes, str] | None:
    """Tải một ảnh tĩnh của chính Bếp Việt; đường dẫn đã được kiểm tra ở nơi gọi."""
    settings = get_settings()
    public_base = str(settings.frontend_url).rstrip("/")
    asset_base = (settings.email_asset_base_url or public_base).rstrip("/")
    asset_url = urljoin(f"{asset_base}/", normalized_path.lstrip("/"))
    try:
        with httpx.Client(timeout=min(settings.email_timeout_seconds, 6)) as client:
            response = client.get(asset_url)
            response.raise_for_status()
    except (httpx.HTTPError, ValueError):
        return None
    content_type = response.headers.get("content-type", "").split(";", maxsplit=1)[0]
    if not content_type.startswith("image/") or len(response.content) > max_bytes:
        return None
    return response.content, content_type


# Dựng ảnh tách nền mất khoảng 1 giây/món: nhớ kết quả để gửi nhiều người hay gửi lại nhanh.
_DISH_PNG_CACHE: OrderedDict[tuple[bytes, int], bytes] = OrderedDict()
_DISH_PNG_CACHE_SIZE = 24
_dish_png_lock = threading.Lock()


def _cached_dish_png(source: bytes, max_bytes: int, compose: Callable[..., bytes]) -> bytes:
    key = (hashlib.sha256(source).digest(), max_bytes)
    with _dish_png_lock:
        cached = _DISH_PNG_CACHE.get(key)
        if cached is not None:
            _DISH_PNG_CACHE.move_to_end(key)
            return cached
    png = compose(source, max_bytes=max_bytes)
    with _dish_png_lock:
        _DISH_PNG_CACHE[key] = png
        while len(_DISH_PNG_CACHE) > _DISH_PNG_CACHE_SIZE:
            _DISH_PNG_CACHE.popitem(last=False)
    return png


def _email_image_source(
    image_path: str,
    image_index: int,
    remaining_bytes: int = 16_000_000,
    slug: str | None = None,
) -> tuple[str, tuple[str, bytes, str, str] | None]:
    settings = get_settings()
    public_base = str(settings.frontend_url).rstrip("/")
    # Recipe image paths come from our catalog. Never fetch arbitrary absolute URLs
    # from the backend: that would turn an admin email into an SSRF primitive.
    remote_image = image_path.startswith(("https://", "http://"))
    normalized_path = "" if remote_image else image_path.replace("\\", "/")
    if not remote_image and (
        normalized_path.startswith("//")
        or any(segment == ".." for segment in normalized_path.split("/"))
    ):
        return "", None
    if normalized_path and not normalized_path.startswith("/"):
        normalized_path = f"/{normalized_path}"
    public_url = image_path if remote_image else f"{public_base}{normalized_path}"
    if remaining_bytes <= 0:
        return public_url, None
    content_id = f"bep-viet-meal-{image_index}"

    # Ưu tiên ảnh tách nền; đổi WebP alpha sang PNG để email hiển thị ổn định.
    cutout_paths: list[str] = []
    if slug and SAFE_SLUG.fullmatch(slug):
        cutout_paths.extend(
            f"/images/recipes/edited/{slug}-{width}.webp" for width in (1600, 1536, 960, 480)
        )
        if normalized_path.startswith("/images/recipes/edited/") and normalized_path.endswith(
            ".webp"
        ):
            cutout_paths.insert(0, normalized_path)
        for cutout_path in dict.fromkeys(cutout_paths):
            cutout = _fetch_public_image(cutout_path, 8_000_000)
            if cutout is None:
                continue
            try:
                from PIL import Image

                from app.modules.auth.email_images import (
                    EMAIL_DISH_MAX_BYTES,
                    compose_dish_cutout,
                )
            except ImportError:
                # Pillow chưa cài: gửi ảnh WebP tách nền gốc.
                return f"cid:{content_id}", (
                    content_id,
                    cutout[0],
                    "image/webp",
                    f"{slug}.webp",
                )
            try:
                dish_png = _cached_dish_png(
                    cutout[0], min(remaining_bytes, EMAIL_DISH_MAX_BYTES), compose_dish_cutout
                )
            except (OSError, ValueError, Image.DecompressionBombError):
                logger.warning("Không tối ưu được ảnh tách nền cho email món %s", slug)
                # Giữ ảnh tách nền nếu không tối ưu được; không dùng ảnh có nền.
                return f"{public_base}{cutout_path}", None
            return f"cid:{content_id}", (content_id, dish_png, "image/png", f"{slug}.png")

    # Không gửi ảnh gốc có nền khi thiếu ảnh tách nền trong catalog.
    if slug and SAFE_SLUG.fullmatch(slug):
        return "", None

    if remote_image:
        return image_path, None
    if not normalized_path:
        return "", None
    if not normalized_path.startswith("/images/recipes/edited/"):
        return "", None
    original = _fetch_public_image(normalized_path, min(8_000_000, remaining_bytes))
    if original is None:
        return public_url, None
    filename = Path(normalized_path).name or f"mon-an-{image_index}"
    return f"cid:{content_id}", (content_id, original[0], original[1], filename)


def _email_button(url: str, label: str) -> str:
    """Nút “bulletproof”: bảng có nền màu nên vẫn hiện như nút trên Outlook."""
    return (
        "<table role='presentation' cellspacing='0' cellpadding='0' "
        "style='border-collapse:separate'><tr>"
        "<td bgcolor='#b43b2c' style='border-radius:999px;background:#b43b2c'>"
        f"<a href='{escape(url, quote=True)}' style='display:inline-block;padding:12px 24px;"
        "font-size:14px;font-weight:700;line-height:1;color:#ffffff;text-decoration:none;"
        f"border-radius:999px'>{escape(label)}</a></td></tr></table>"
    )


def send_meal_suggestion_email(
    *,
    recipient: str,
    recipient_name: str,
    meal_type: str,
    subject: str,
    intro_message: str,
    closing_message: str,
    recipes: list[dict[str, str]],
    plan_date: date | None = None,
) -> None:
    meal_label = MEAL_LABELS.get(meal_type, "bữa tối")
    greeting_name = recipient_name.strip() or "bạn"
    safe_name = escape(greeting_name)
    safe_intro = escape(intro_message).replace("\n", "<br>")
    safe_closing = escape(closing_message).replace("\n", "<br>")
    settings = get_settings()
    site_base = str(settings.frontend_url).rstrip("/")
    inline_images: list[tuple[str, bytes, str, str]] = []
    inline_bytes = 0
    text_cards: list[str] = []
    html_cards: list[str] = []
    title_font = "Georgia,'Times New Roman',serif"

    for index, recipe in enumerate(recipes):
        slug = recipe["slug"]
        name = recipe["name"]
        excerpt = recipe.get("excerpt", "")
        recipe_url = f"{site_base}/recipes/{slug}"
        image_source, inline_image = _email_image_source(
            recipe["image_path"], index, remaining_bytes=16_000_000 - inline_bytes, slug=slug
        )
        if inline_image is not None:
            inline_images.append(inline_image)
            inline_bytes += len(inline_image[1])
        text_cards.append(f"{index + 1}. {name}\n{excerpt}\nXem công thức: {recipe_url}")
        safe_url = escape(recipe_url, quote=True)
        image_row = (
            "<tr><td bgcolor='#fbf8f3' style='padding:8px 16px 0;background:#fbf8f3;"
            "line-height:0;text-align:center'>"
            f"<a href='{safe_url}' style='display:block;text-decoration:none'>"
            f"<img src='{escape(image_source, quote=True)}' alt='{escape(name, quote=True)}' "
            "width='544' style='display:block;width:100%;max-width:544px;height:auto;margin:0 auto;"
            "border:0;outline:none'></a></td></tr>"
            if image_source
            else ""
        )
        html_cards.append(
            "<tr><td style='padding:0 0 22px'>"
            "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
            "style='width:100%;border:1px solid #ecdccb;border-radius:18px;overflow:hidden;"
            "border-collapse:separate;background:#ffffff;"
            "box-shadow:0 10px 26px rgba(74,47,27,0.08)'>"
            f"{image_row}"
            "<tr><td style='padding:20px 22px 22px'>"
            "<div style='margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1.4px;"
            f"color:#b7791f'>MÓN {index + 1} / {len(recipes)}</div>"
            f"<h2 style='margin:0 0 8px;font-family:{title_font};font-size:23px;"
            f"font-weight:700;line-height:1.3;color:#2f2320'>{escape(name)}</h2>"
            f"<p style='margin:0 0 18px;font-size:14px;color:#6b5b51;line-height:1.65'>"
            f"{escape(excerpt)}</p>"
            f"{_email_button(recipe_url, 'Xem công thức')}"
            "</td></tr></table></td></tr>"
        )

    dish_names = ", ".join(recipe["name"] for recipe in recipes)
    if plan_date is None:
        hero_message = f"{len(recipes)} món được đề xuất cho {meal_label} ngon miệng tại nhà."
        hero_label = f"GỢI Ý {meal_label.upper()} · BẾP VIỆT"
    else:
        formatted_plan_date = plan_date.strftime("%d/%m/%Y")
        hero_message = (
            f"{len(recipes)} món đã có trong kế hoạch {meal_label} ngày {formatted_plan_date}."
        )
        hero_label = f"NHẮC LỊCH {meal_label.upper()} · BẾP VIỆT"
    text = (
        f"Chào {greeting_name},\n\n{intro_message}\n\n"
        f"{hero_message}\n\n"
        + "\n\n".join(text_cards)
        + (f"\n\n{closing_message}" if closing_message else "")
        + "\n\nThân mến,\nĐội ngũ Bếp Việt"
    )
    html = (
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;border-collapse:separate;margin:0 0 24px;border-radius:18px;"
        "background:#fff6e9;border:1px solid #ead8c4'>"
        "<tr><td style='padding:24px 24px 22px'>"
        "<div style='font-size:11px;font-weight:700;letter-spacing:1.6px;color:#a74735'>"
        f"{hero_label}</div>"
        f"<h1 style='margin:10px 0 6px;font-family:{title_font};font-size:28px;"
        f"font-weight:700;line-height:1.25;color:#762b21'>Chào {safe_name},</h1>"
        "<p style='margin:0;font-size:14px;line-height:1.6;color:#65574f'>"
        f"{escape(hero_message)}</p>"
        "</td></tr></table>"
        f"<p style='margin:0 0 24px;color:#49382f;font-size:15px;line-height:1.75'>{safe_intro}</p>"
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;border-collapse:collapse'>"
        + "".join(html_cards)
        + "</table>"
        + (
            f"<p style='margin:4px 0 0;color:#49382f;font-size:15px;line-height:1.75'>"
            f"{safe_closing}</p>"
            if safe_closing
            else ""
        )
        + "<p style='margin:20px 0 0;color:#6b5b51;font-size:14px;line-height:1.6'>Thân mến,<br>"
        f"<strong style='font-family:{title_font};color:#762b21'>Đội ngũ Bếp Việt</strong></p>"
    )
    _send_message(
        recipient=recipient,
        subject=subject,
        text=text,
        html=html,
        inline_images=inline_images,
        preheader=f"{hero_message} {dish_names}"[:140],
    )


def send_meal_plan_reminder_email(
    *,
    recipient: str,
    recipient_name: str,
    meal_type: str,
    plan_date: date,
    recipes: list[dict[str, str]],
) -> None:
    meal_label = MEAL_LABELS.get(meal_type, "bữa tối")
    formatted_plan_date = plan_date.strftime("%d/%m/%Y")
    send_meal_suggestion_email(
        recipient=recipient,
        recipient_name=recipient_name,
        meal_type=meal_type,
        subject=f"Nhắc kế hoạch {meal_label} ngày {formatted_plan_date} | Bếp Việt",
        intro_message=(
            f"Bếp Việt xin nhắc bạn về thực đơn {meal_label} ngày {formatted_plan_date}. "
            "Đây là những món bạn đã thêm vào kế hoạch của mình:"
        ),
        closing_message="Chúc bạn chuẩn bị bữa cơm thật vui và ngon miệng cùng gia đình.",
        recipes=recipes,
        plan_date=plan_date,
    )


# 7 ngày x 3 bữa (sáng, trưa, tối).
WEEKLY_PLAN_SLOTS = 21
WEEKLY_REMINDER_TIPS = (
    "Chọn trước các bữa tối cả tuần, rồi thêm bữa trưa và bữa sáng nếu cần: đi chợ một lần "
    "sẽ đỡ mất thời gian và đỡ lãng phí thực phẩm.",
    "Xen kẽ món kho, canh, xào và rau luộc để bữa cơm đủ vị, đủ chất.",
    "Chưa biết nấu gì? Hãy nhờ Chú Rồng gợi ý món theo khẩu vị và số người ăn trong nhà.",
)


def _weekly_plan_summary(planned_meals: int) -> tuple[str, str]:
    if planned_meals <= 0:
        return (
            "Tuần tới chưa có bữa nào trong kế hoạch",
            "Chỉ cần vài phút chọn món, cả tuần sẽ nhẹ đầu hơn nhiều.",
        )
    if planned_meals >= WEEKLY_PLAN_SLOTS:
        return (
            f"Đã đủ {WEEKLY_PLAN_SLOTS}/{WEEKLY_PLAN_SLOTS} bữa cho tuần tới",
            "Kế hoạch đã đầy đủ. Bạn có thể xem lại và đổi món nếu muốn.",
        )
    missing = WEEKLY_PLAN_SLOTS - planned_meals
    return (
        f"Đã lên {planned_meals}/{WEEKLY_PLAN_SLOTS} bữa cho tuần tới",
        f"Còn {missing} bữa chưa có món. Bổ sung cho đủ để tuần mới thật thong thả.",
    )


def _weekly_progress_bar(planned_meals: int) -> str:
    filled = round(min(max(planned_meals, 0), WEEKLY_PLAN_SLOTS) / WEEKLY_PLAN_SLOTS * 100)
    cell = "height:10px;line-height:10px;font-size:0"
    filled_cell = (
        f"<td width='{filled}%' bgcolor='#b43b2c' style='width:{filled}%;{cell};"
        "background:#b43b2c'>&nbsp;</td>"
        if filled
        else ""
    )
    rest_cell = (
        f"<td bgcolor='#f0e4d6' style='{cell};background:#f0e4d6'>&nbsp;</td>"
        if filled < 100
        else ""
    )
    return (
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;border-collapse:separate;border-radius:999px;overflow:hidden;"
        f"background:#f0e4d6'><tr>{filled_cell}{rest_cell}</tr></table>"
    )


def send_weekly_plan_reminder_email(
    *,
    recipient: str,
    recipient_name: str,
    week_start: date,
    planned_meals: int,
    unsubscribe_url: str,
) -> None:
    """Email nhắc lên kế hoạch bữa ăn tuần mới (gửi tối Chủ nhật), kèm link hủy một chạm."""
    settings = get_settings()
    site_base = str(settings.frontend_url).rstrip("/")
    planner_url = f"{site_base}/planner"
    settings_url = f"{site_base}/account/settings"
    week_label = f"{week_start:%d/%m} – {week_start + timedelta(days=6):%d/%m}"
    greeting_name = recipient_name.strip() or "bạn"
    summary_title, summary_detail = _weekly_plan_summary(planned_meals)
    cta_label = "Lên kế hoạch tuần tới"
    reason = (
        "Bạn nhận email này vì tài khoản Bếp Việt đang bật “Nhắc kế hoạch tuần” "
        "(gửi lúc 21:00 tối Chủ nhật, giờ Việt Nam)."
    )
    title_font = "Georgia,'Times New Roman',serif"

    text = (
        f"Chào {greeting_name},\n\n"
        f"Tuần mới ({week_label}) sắp bắt đầu. {summary_title}. {summary_detail}\n\n"
        f"{cta_label}: {planner_url}\n\n"
        "Vài gợi ý nhỏ:\n"
        + "\n".join(f"- {tip}" for tip in WEEKLY_REMINDER_TIPS)
        + "\n\nChúc bạn một tuần nhiều bữa cơm ngon.\nĐội ngũ Bếp Việt\n\n"
        f"{reason}\n"
        f"Hủy nhận email nhắc tuần (một lần bấm): {unsubscribe_url}\n"
        f"Quản lý thông báo trong Cài đặt: {settings_url}"
    )
    tips_html = "".join(
        f"<li style='margin:0 0 8px'>{escape(tip)}</li>" for tip in WEEKLY_REMINDER_TIPS
    )
    link_style = "color:#9d3e2d;text-decoration:underline"
    html = (
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;border-collapse:separate;margin:0 0 22px;border-radius:18px;"
        "background:#fff6e9;border:1px solid #ead8c4'>"
        "<tr><td style='padding:24px 24px 22px'>"
        "<div style='font-size:11px;font-weight:700;letter-spacing:1.6px;color:#a74735'>"
        "KẾ HOẠCH TUẦN MỚI · BẾP VIỆT</div>"
        f"<h1 style='margin:10px 0 6px;font-family:{title_font};font-size:26px;"
        f"font-weight:700;line-height:1.3;color:#762b21'>Chào {escape(greeting_name)},</h1>"
        "<p style='margin:0;font-size:15px;line-height:1.65;color:#65574f'>"
        f"Tuần mới <strong>{escape(week_label)}</strong> sắp bắt đầu. "
        "Dành vài phút tối nay lên thực đơn để cả nhà có những bữa cơm chủ động, ngon miệng."
        "</p></td></tr></table>"
        "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' "
        "style='width:100%;border-collapse:separate;margin:0 0 22px;border-radius:14px;"
        "background:#ffffff;border:1px solid #ecdccb'>"
        "<tr><td style='padding:18px 20px'>"
        "<div style='margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1.4px;"
        "color:#b7791f'>TUẦN TỚI CỦA BẠN</div>"
        f"<div style='margin:0 0 4px;font-family:{title_font};font-size:20px;font-weight:700;"
        f"line-height:1.35;color:#2f2320'>{escape(summary_title)}</div>"
        f"<p style='margin:0 0 14px;font-size:14px;line-height:1.6;color:#6b5b51'>"
        f"{escape(summary_detail)}</p>"
        f"{_weekly_progress_bar(planned_meals)}"
        "</td></tr></table>"
        f"<div style='margin:0 0 26px'>{_email_button(planner_url, cta_label)}</div>"
        "<p style='margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1.4px;"
        "color:#b7791f'>VÀI GỢI Ý NHỎ</p>"
        "<ul style='margin:0 0 22px;padding-left:20px;font-size:14px;line-height:1.65;"
        f"color:#49382f'>{tips_html}</ul>"
        "<p style='margin:0 0 22px;color:#6b5b51;font-size:14px;line-height:1.6'>"
        "Chúc bạn một tuần nhiều bữa cơm ngon,<br>"
        f"<strong style='font-family:{title_font};color:#762b21'>Đội ngũ Bếp Việt</strong></p>"
        "<div style='padding-top:16px;border-top:1px solid #eee3d7;font-size:12px;"
        "line-height:1.7;color:#76675d'>"
        f"{escape(reason)} "
        f"<a href='{escape(unsubscribe_url, quote=True)}' style='{link_style}'>"
        "Hủy nhận email nhắc tuần</a> chỉ với một lần bấm, hoặc quản lý thông báo trong "
        f"<a href='{escape(settings_url, quote=True)}' style='{link_style}'>Cài đặt tài khoản</a>."
        "</div>"
    )
    _send_message(
        recipient=recipient,
        subject=f"Lên kế hoạch bữa ăn tuần {week_label} | Bếp Việt",
        text=text,
        html=html,
        preheader=f"{summary_title}. Dành vài phút lên thực đơn tuần {week_label}."[:140],
        headers={
            "List-Unsubscribe": f"<{unsubscribe_url}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
    )


def deliver_security_email(session: Session, outbox_id: UUID) -> bool:
    now = datetime.now(UTC)
    outbox = session.scalar(
        select(SecurityEmailOutbox)
        .where(
            SecurityEmailOutbox.id == outbox_id,
            SecurityEmailOutbox.sent_at.is_(None),
            SecurityEmailOutbox.next_attempt_at <= now,
        )
        .with_for_update(skip_locked=True)
    )
    if outbox is None:
        return False

    recipient, event = outbox.recipient, outbox.event
    # Claim before contacting SMTP so concurrent workers do not send the same event.
    outbox.next_attempt_at = now + timedelta(minutes=2)
    session.commit()
    try:
        send_security_notification(recipient=recipient, event=event)
    except EmailDeliveryError as exc:
        failed = session.get(SecurityEmailOutbox, outbox_id)
        if failed is not None and failed.sent_at is None:
            failed.attempts += 1
            retry_minutes = min(2 ** min(failed.attempts, 8), 360)
            failed.next_attempt_at = datetime.now(UTC) + timedelta(minutes=retry_minutes)
            session.commit()
        logger.warning("Security email delivery failed; retry scheduled (%s).", type(exc).__name__)
        return False

    delivered = session.get(SecurityEmailOutbox, outbox_id)
    if delivered is not None and delivered.sent_at is None:
        delivered.sent_at = datetime.now(UTC)
        session.commit()
    return True


def _dispatch_due_security_emails() -> None:
    from app.db.session import SessionLocal

    now = datetime.now(UTC)
    with SessionLocal() as session:
        outbox_ids = list(
            session.scalars(
                select(SecurityEmailOutbox.id)
                .where(
                    SecurityEmailOutbox.sent_at.is_(None),
                    SecurityEmailOutbox.next_attempt_at <= now,
                )
                .order_by(SecurityEmailOutbox.created_at)
                .limit(10)
            )
        )
    for outbox_id in outbox_ids:
        with SessionLocal() as session:
            try:
                deliver_security_email(session, outbox_id)
            except Exception as exc:  # Keep the worker alive for later retry cycles.
                session.rollback()
                logger.error("Security email worker failed (%s).", type(exc).__name__)


def deliver_support_ticket_email(session: Session, ticket_id: UUID) -> bool:
    from app.modules.support.models import SupportTicket
    from app.modules.support.service import ticket_reference

    now = datetime.now(UTC)
    ticket = session.scalar(
        select(SupportTicket)
        .where(
            SupportTicket.id == ticket_id,
            SupportTicket.notification_sent_at.is_(None),
            SupportTicket.notification_next_attempt_at <= now,
        )
        .with_for_update(skip_locked=True)
    )
    if ticket is None:
        return False

    ticket.notification_next_attempt_at = now + timedelta(minutes=2)
    session.commit()
    try:
        send_support_ticket_notification(
            name=ticket.name,
            sender=ticket.email,
            topic_id=ticket.topic,
            subject=ticket.subject,
            body=ticket.message,
            created_at=ticket.created_at,
            reference=ticket_reference(ticket.id),
        )
    except EmailDeliveryError as exc:
        failed = session.get(SupportTicket, ticket_id)
        if failed is not None and failed.notification_sent_at is None:
            failed.notification_attempts += 1
            retry_minutes = min(2 ** min(failed.notification_attempts, 8), 360)
            failed.notification_next_attempt_at = datetime.now(UTC) + timedelta(
                minutes=retry_minutes
            )
            session.commit()
        logger.warning("Support email delivery failed; retry scheduled (%s).", type(exc).__name__)
        return False

    delivered = session.get(SupportTicket, ticket_id)
    if delivered is not None and delivered.notification_sent_at is None:
        delivered.notification_sent_at = datetime.now(UTC)
        session.commit()
    return True


def _dispatch_due_support_emails() -> None:
    from app.db.session import SessionLocal
    from app.modules.support.models import SupportTicket

    now = datetime.now(UTC)
    with SessionLocal() as session:
        ticket_ids = list(
            session.scalars(
                select(SupportTicket.id)
                .where(
                    SupportTicket.notification_sent_at.is_(None),
                    SupportTicket.notification_next_attempt_at <= now,
                )
                .order_by(SupportTicket.created_at)
                .limit(10)
            )
        )
    for ticket_id in ticket_ids:
        with SessionLocal() as session:
            try:
                deliver_support_ticket_email(session, ticket_id)
            except Exception as exc:
                session.rollback()
                logger.error("Support email worker failed (%s).", type(exc).__name__)


async def run_security_email_worker() -> None:
    while True:
        try:
            await asyncio.to_thread(_dispatch_due_security_emails)
            await asyncio.to_thread(_dispatch_due_support_emails)
        except Exception as exc:  # Keep the worker alive if a polling cycle fails.
            logger.error("Security email polling failed (%s).", type(exc).__name__)
        await asyncio.sleep(30)
