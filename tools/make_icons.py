# 產生圖示：python tools/make_icons.py
from PIL import Image, ImageDraw
import pathlib
w = pathlib.Path(__file__).resolve().parent.parent; S = 720
im = Image.new("RGB", (S, S), "#12734e"); d = ImageDraw.Draw(im)
d.rounded_rectangle((210, 150, 510, 570), 18, fill="#ffffff")
for i, x in enumerate((450, 470, 420, 460, 360)): d.rounded_rectangle((250, 215 + i * 62, x, 233 + i * 62), 9, fill="#b9c4c9")
for x, y, a, b in ((130, 90, 1, 1), (590, 90, -1, 1), (590, 630, -1, -1), (130, 630, 1, -1)):
    d.line([(x + a * 95, y), (x, y), (x, y + b * 95)], fill="#3ddc97", width=26, joint="curve")
im.resize((180, 180), Image.LANCZOS).save(w / "apple-touch-icon.png"); im.resize((48, 48), Image.LANCZOS).save(w / "favicon.png")
