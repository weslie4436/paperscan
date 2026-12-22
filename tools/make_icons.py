# 由 tools/icon.png（使用者定稿的圖，1024×1024、滿版直角）縮出各尺寸：python tools/make_icons.py，再跑 bump.py
from pathlib import Path
from PIL import Image
w = Path(__file__).resolve().parent.parent; im = Image.open(w / "tools/icon.png").convert("RGB")
for name, n in (("apple-touch-icon.png", 180), ("favicon.png", 48)):
    im.resize((n, n), Image.LANCZOS).save(w / name, optimize=True)
