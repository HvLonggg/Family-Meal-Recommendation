"""Vẽ biểu tượng nhỏ (badge) cho thông báo Android: nồi bốc hơi, trắng trên nền trong suốt.

Android chỉ lấy kênh alpha của badge (vẽ thành hình đơn sắc trên thanh trạng thái), nên logo màu
sẽ thành một ô vuông trắng. Chạy lại khi cần đổi hình:

    python frontend/scripts/generate-notification-badge.py
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 96
SCALE = 8  # vẽ lớn rồi thu nhỏ để viền mượt
OUT = Path(__file__).resolve().parents[1] / "public" / "icons" / "notification-badge.png"


def main() -> None:
    big = SIZE * SCALE
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    white = (255, 255, 255, 255)

    def s(value: float) -> int:
        return round(value * SCALE)

    # Thân nồi (bo tròn đáy), vành nồi và hai quai.
    draw.rounded_rectangle((s(18), s(46), s(78), s(80)), radius=s(12), fill=white)
    draw.rounded_rectangle((s(12), s(40), s(84), s(49)), radius=s(4), fill=white)
    draw.rounded_rectangle((s(4), s(52), s(20), s(59)), radius=s(3), fill=white)
    draw.rounded_rectangle((s(76), s(52), s(92), s(59)), radius=s(3), fill=white)
    # Ba làn hơi: nét cong vẽ bằng chuỗi chấm tròn.
    for x0 in (34, 48, 62):
        for step in range(0, 41):
            t = step / 40
            y = 34 - t * 24
            x = x0 + math.sin(t * math.pi * 2) * 3.2
            r = 2.6
            draw.ellipse((s(x - r), s(y - r), s(x + r), s(y + r)), fill=white)

    image.resize((SIZE, SIZE), Image.Resampling.LANCZOS).save(OUT, optimize=True)
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
