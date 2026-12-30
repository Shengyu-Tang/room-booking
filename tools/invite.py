"""Generate a private WeChat poster locally. Run with --test for a dummy QR."""

import argparse
import json
import os
from pathlib import Path
import re
import sys


LOCAL = Path(__file__).resolve().parents[1] / ".local"
sys.path.insert(0, str(LOCAL / "qrdeps"))
try:
    import qrcode
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit("请先在项目根目录运行 python -m pip install --target .local/qrdeps qrcode pillow")


URL = "https://shengyu-tang.github.io/room-booking/#join="
WIDTH, HEIGHT, SCALE = 1080, 1380, 2
INK, INDIGO, SLATE = "#171E4D", "#4F4AD7", "#505E7D"
FONTS = Path(os.getenv("WINDIR", "C:/Windows")) / "Fonts"


def group_code():
    try:
        data = json.loads((LOCAL / "cloud.json").read_text(encoding="utf-8-sig"))
        code = data.get("group_code") if isinstance(data, dict) else None
    except (OSError, ValueError):
        sys.exit("无法读取 .local/cloud.json，请检查本地配置。")
    if not isinstance(code, str) or not re.fullmatch(r"[a-fA-F0-9]{20}", code):
        sys.exit("group_code 必须为 20 位十六进制群口令。")
    return code


def qr_image(code):
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_Q, border=4)
    qr.add_data(URL + code, optimize=0)
    qr.make(fit=True)
    qr.box_size = 646 // (qr.modules_count + 2 * qr.border)
    return qr.make_image(fill_color=INK, back_color="white").convert("RGB")


def poster(code):
    image = Image.new("RGB", (WIDTH * SCALE, HEIGHT * SCALE), "white")
    draw = ImageDraw.Draw(image)

    def coords(*args):
        return tuple(round(n * SCALE) for n in args)

    def label(text, x, y, size, color, font="msyh.ttc"):
        face = ImageFont.truetype(str(FONTS / font), size * SCALE)
        box = draw.textbbox((0, 0), text, font=face)
        pos = (x * SCALE - (box[0] + box[2]) / 2, y * SCALE - (box[1] + box[3]) / 2)
        draw.text(pos, text, font=face, fill=color)

    # Two overlapping curves echo the coastline without touching the code.
    for x in range(WIDTH * SCALE):
        t = x / (WIDTH * SCALE)
        color = tuple(round(a + (b - a) * t) for a, b in zip((49, 50, 157), (92, 84, 221)))
        draw.line((x, 0, x, 360 * SCALE), fill=color)
    for i in range(8):
        r = 180 + i * 28
        draw.ellipse(coords(1160-r, 370-r, 1160+r, 370+r), outline="#746DE5", width=2)
        draw.ellipse(coords(-75-r, -110-r, -75+r, -110+r), outline="#4848B4", width=2)
    draw.ellipse(coords(-690, 282, 1550, 1210), fill="#DBE1FF")
    draw.ellipse(coords(-520, 291, 1670, 1160), fill="white")
    draw.rectangle(coords(0, 400, WIDTH, HEIGHT), fill="white")

    # Calendar with check mark.
    draw.rounded_rectangle(coords(144, 95, 224, 166), 14 * SCALE, outline="white", width=6*SCALE)
    draw.line(coords(145, 116, 222, 116), fill="white", width=5*SCALE)
    for x in (164, 204):
        draw.rounded_rectangle(coords(x-3, 84, x+3, 106), 3*SCALE, fill="white")
    draw.line(coords(169, 139, 180, 149, 200, 130), fill="#A7FAE5", width=6*SCALE, joint="curve")
    label("西海岸场地预约", 594, 124, 92, "white", "msyhbd.ttc")
    label("按日期或房间号查询预约人和时段", 540, 223, 38, "#EFF1FF")

    # Draw only the four corners, outside the QR's own four-module quiet zone.
    draw.rounded_rectangle(coords(207, 340, 873, 1006), 36*SCALE, outline=INDIGO, width=9*SCALE)
    draw.rectangle(coords(291, 335, 789, 1010), fill="white")
    draw.rectangle(coords(202, 424, 878, 922), fill="white")
    label("微信扫码查询或长按识别", 540, 1080, 53, INK, "msyhbd.ttc")
    label("填写姓名，选择房间和时段，冲突自动提醒", 540, 1161, 36, SLATE)

    draw.rounded_rectangle(coords(76, 1231, 1004, 1323), 25*SCALE, fill="#F1F3FF")
    draw.arc(coords(139, 1255, 163, 1285), 180, 360, fill=INDIGO, width=4*SCALE)
    draw.rounded_rectangle(coords(133, 1268, 169, 1297), 6*SCALE, fill=INDIGO)
    draw.ellipse(coords(148, 1276, 154, 1284), fill="white")
    label("仅限群内使用", 289, 1277, 32, INDIGO, "msyhbd.ttc")
    draw.line(coords(428, 1257, 428, 1297), fill="#C3C8EA", width=2*SCALE)
    label("群口令", 525, 1277, 30, SLATE)
    label(code, 773, 1279, 31, INK, "consola.ttf")

    # Only type and artwork are antialiased. Each QR module stays pixel-aligned.
    image = image.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
    qr = qr_image(code)
    image.paste(qr, ((WIDTH - qr.width) // 2, 673 - qr.height // 2))
    return image


def main():
    parser = argparse.ArgumentParser(description="生成群内预约二维码，仅限私下转发。")
    parser.add_argument("--test", action="store_true", help="生成样张，不读取本地群口令。")
    args = parser.parse_args()
    code = "0" * 20 if args.test else group_code()
    LOCAL.mkdir(mode=0o700, parents=True, exist_ok=True)
    output = LOCAL / ("test-poster.png" if args.test else "群内预约二维码.png")
    poster(code).save(output, optimize=True)
    print(f"已生成 {output.name}")


if __name__ == "__main__":
    main()
