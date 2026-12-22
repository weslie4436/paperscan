# 紙本掃描（手機網頁）

用手機瀏覽器把紙本文件一張一張掃進來：即時框出紙張、拿穩自動拍、去背景拉正、可拖曳四角修正。

- 網址：https://weslie4436.github.io/paperscan/
- 照片先存在手機裡，按「送出」後在手機上加密，直接傳到自家電腦；確認入庫後才從手機刪除。
- 收件口只收不給，沒有配對的裝置投不進來。這個庫只有程式，沒有任何文件或鑰匙。
- 框邊模型自帶在 `vendor/`，頁面不連任何外部服務。

## 改版

```
python tools/bump.py
```

會一起更新 `version.json`、所有 `?v=`、內嵌版本與畫面上的版本號，再 commit、push。

## 第三方元件

`vendor/scanic-ml-0.2.0/`：[scanic](https://github.com/marquaye/scanic) 1.8.0 與 scanic-ml 0.2.0（MIT），內含 ONNX Runtime Web（MIT）。原檔未修改，只把 `scanic-ort.wasm.min.js` 改名為 `ort.js`。
