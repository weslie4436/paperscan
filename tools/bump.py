# 門面版本 +1：python tools/bump.py
import json, re, pathlib
w = pathlib.Path(__file__).resolve().parent.parent
v = json.loads((w / "version.json").read_text())["v"] + 1
(w / "version.json").write_text(json.dumps({"v": v}) + "\n")
p = w / "index.html"; s = p.read_text(encoding="utf-8")
s = re.sub(r"\?v=\d+", f"?v={v}", s); s = re.sub(r"var APP_V = \d+;", f"var APP_V = {v};", s); s = re.sub(r'(<span id="ver">)\d+', rf"\g<1>{v}", s)
p.write_text(s, encoding="utf-8", newline="\n")
for n in ("app.js", "store.js"):  # 模組互相引用也要帶版本，否則手機會新舊混用
    f = w / n; f.write_text(re.sub(r"\.js\?v=\d+", f".js?v={v}", f.read_text(encoding="utf-8")), encoding="utf-8", newline="\n")
print("v", v)
