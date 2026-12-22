# 紙本掃描（手機網頁）

用手機瀏覽器把紙本文件一張一張掃進來：即時框出紙張、拿穩自動拍、去背景拉正、可拖曳四角修正。

- 網址：https://weslie4436.github.io/paperscan/
- 目前是**試拍版**：照片只在手機的記憶體裡，不上傳，關掉頁面就清除。
- 框邊模型自帶在 `vendor/`，頁面不連任何外部服務。

## 改版

```
python tools/bump.py
```

會一起更新 `version.json`、所有 `?v=`、內嵌版本與畫面上的版本號，再 commit、push。

## 第三方元件

`vendor/scanic-ml-0.2.0/`：[scanic](https://github.com/marquaye/scanic) 1.8.0 與 scanic-ml 0.2.0（MIT），內含 ONNX Runtime Web（MIT）。原檔未修改，只把 `scanic-ort.wasm.min.js` 改名為 `ort.js`。
