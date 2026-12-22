// 紙本掃描：相機 → 即時框邊 → 穩住自動拍 → 檢查 → 送回家（送件在 store.js）。
import { FIND, KEY, all, box, drop, get, newId, pump, put, tidy } from './store.js?v=4';
const $ = id => document.getElementById(id);
const VENDOR = new URL('./vendor/scanic-ml-0.2.0/', import.meta.url).href;
const N = 224, HOLD = 600, BLUR = .12;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const ctx = c => c.getContext('2d', { willReadFrequently: true });

// ───────── 框邊模型
let ort, session, loading;
const inC = canvas(N, N), inX = ctx(inC), inF = new Float32Array(N * N * 3);
const MEAN = [.485, .456, .406], STD = [.229, .224, .225];
function loadModel() {
  return loading ||= (async () => {
    ort = await import(VENDOR + 'ort.js');
    ort.env.wasm.wasmPaths = VENDOR; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
    const r = await fetch(VENDOR + 'doccornernet_lean.ort');
    if (!r.ok) throw new Error('框邊模型下載失敗');
    session = await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  })().catch(e => { loading = null; throw e; });
}
/** 來源 → { q: 四角（0–1，左上起順時針）, score } */
async function detect(src) {
  inX.imageSmoothingQuality = 'medium';
  inX.drawImage(src, 0, 0, N, N);
  const d = inX.getImageData(0, 0, N, N).data;
  for (let i = 0, j = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) inF[j++] = (d[i + c] / 255 - MEAN[c]) / STD[c];
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', inF, [1, N, N, 3]) });
  let q, s;
  for (const k in out) { const v = out[k].data; if (v.length === 8) q = [0, 1, 2, 3].map(i => ({ x: v[i * 2], y: v[i * 2 + 1] })); else s = 1 / (1 + Math.exp(-v[0])); }
  return { q, score: s };
}

// ───────── 幾何
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const px = (q, w, h) => q.map(p => ({ x: p.x * w, y: p.y * h }));
const area = q => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;
/** 像不像一張紙：四個角都在 50–130 度、對邊長度差不多 */
function paperLike(p) {
  for (let i = 0; i < 4; i++) {
    const a = p[(i + 3) % 4], b = p[i], c = p[(i + 1) % 4], u = { x: a.x - b.x, y: a.y - b.y }, v = { x: c.x - b.x, y: c.y - b.y };
    if (u.x * v.y - u.y * v.x >= 0) return false; // 不是凸的，或順序反了
    if (Math.abs((u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y) || 1)) > .643) return false;
  }
  const r = (a, b) => Math.max(a, b) / Math.max(1, Math.min(a, b));
  return r(dist(p[0], p[1]), dist(p[3], p[2])) < 1.8 && r(dist(p[1], p[2]), dist(p[0], p[3])) < 1.8;
}
/** 成品座標 → 原圖座標的投影矩陣 */
function homography(q, w, h) {
  const d = [[0, 0], [w, 0], [w, h], [0, h]], A = [];
  d.forEach(([x, y], i) => { A.push([x, y, 1, 0, 0, 0, -x * q[i].x, -y * q[i].x, q[i].x], [0, 0, 0, x, y, 1, -x * q[i].y, -y * q[i].y, q[i].y]); });
  for (let i = 0; i < 8; i++) {
    let m = i; for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]];
    for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < 9; c++) A[r][c] -= f * A[i][c]; }
  }
  return A.map((r, i) => r[8] / r[i]);
}
/** 依四角裁切拉正 */
function warp(src, q, limit) {
  const p = px(q, src.width, src.height);
  let w = Math.max(dist(p[0], p[1]), dist(p[3], p[2])), h = Math.max(dist(p[0], p[3]), dist(p[1], p[2]));
  const f = Math.min(1, limit / Math.max(w, h)); w = Math.max(16, Math.round(w * f)); h = Math.max(16, Math.round(h * f));
  const H = homography(p, w, h), W = src.width, S = ctx(src).getImageData(0, 0, W, src.height).data, out = canvas(w, h), o = ctx(out), im = o.createImageData(w, h), D = im.data;
  for (let y = 0, k = 0; y < h; y++) {
    let a = H[1] * y + H[2], b = H[4] * y + H[5], c = H[7] * y + 1;
    for (let x = 0; x < w; x++, k += 4, a += H[0], b += H[3], c += H[6]) {
      const sx = Math.min(W - 2, Math.max(0, a / c)), sy = Math.min(src.height - 2, Math.max(0, b / c)), x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i = (y0 * W + x0) * 4, j = i + W * 4;
      for (let t = 0; t < 3; t++) D[k + t] = (S[i + t] * (1 - fx) + S[i + 4 + t] * fx) * (1 - fy) + (S[j + t] * (1 - fx) + S[j + 4 + t] * fx) * fy;
      D[k + 3] = 255;
    }
  }
  tone(im); o.putImageData(im, 0, 0); return out;
}
/** 柔和提亮：估出紙的底色再除掉，保留印章與彩色 */
function tone(im) {
  const { width: w, height: h, data: D } = im, z = Math.max(6, Math.round(Math.max(w, h) / 160)), gw = Math.ceil(w / z) + 1, gh = Math.ceil(h / z) + 1;
  let G = new Float32Array(gw * gh * 3);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0; const x0 = Math.min(w - 1, x * z), y0 = Math.min(h - 1, y * z);
    for (let v = y0; v < Math.min(h, y0 + z); v += 2) for (let u = x0; u < Math.min(w, x0 + z); u += 2) { s += D[(v * w + u) * 4 + c]; n++; }
    G[(y * gw + x) * 3 + c] = s / n;
  }
  const pass = (r, f) => { const T = new Float32Array(G.length); for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < 3; c++) { const v = []; for (let b = Math.max(0, y - r); b <= Math.min(gh - 1, y + r); b++) for (let a = Math.max(0, x - r); a <= Math.min(gw - 1, x + r); a++) v.push(G[(b * gw + a) * 3 + c]); T[(y * gw + x) * 3 + c] = f(v); } G = T; };
  const avg = v => v.reduce((a, b) => a + b, 0) / v.length;
  pass(3, v => Math.max(...v)); pass(3, avg); pass(3, avg);
  for (let y = 0, k = 0; y < h; y++) {
    const gy = y / z, y0 = gy | 0, fy = gy - y0;
    for (let x = 0; x < w; x++, k += 4) {
      const gx = x / z, x0 = gx | 0, fx = gx - x0, i = (y0 * gw + x0) * 3, j = i + gw * 3;
      for (let c = 0; c < 3; c++) D[k + c] = D[k + c] * 250 / Math.max(40, (G[i + c] * (1 - fx) + G[i + 3 + c] * fx) * (1 - fy) + (G[j + c] * (1 - fx) + G[j + 3 + c] * fx) * fy);
    }
  }
}
/** 清晰度：細節能量／粗輪廓能量。用真實文件照校準：清楚 >0.24，明顯模糊 <0.10。空白紙回 null */
function sharpness(c, q) {
  const p = px(q, c.width, c.height), x = ctx(c); let best = null;
  const at = (u, v) => { const m = (a, b, t) => a + (b - a) * t; return { x: m(m(p[0].x, p[1].x, u), m(p[3].x, p[2].x, u), v), y: m(m(p[0].y, p[1].y, u), m(p[3].y, p[2].y, u), v) }; };
  for (const [u, v] of [[.35, .25], [.5, .45], [.6, .65], [.4, .85]]) {
    const s = 384, o = at(u, v), X = Math.round(Math.min(c.width - s, Math.max(0, o.x - s / 2))), Y = Math.round(Math.min(c.height - s, Math.max(0, o.y - s / 2)));
    if (X < 0 || Y < 0) continue;
    const d = x.getImageData(X, Y, s, s).data, g = new Float32Array(s * s); let a = 0, b = 0;
    for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11;
    for (let r = 4; r < s - 4; r++) for (let i = r * s + 4, e = i + s - 8; i < e; i++) { a += (g[i + 1] - g[i - 1]) ** 2 + (g[i + s] - g[i - s]) ** 2; b += (g[i + 4] - g[i - 4]) ** 2 + (g[i + 4 * s] - g[i - 4 * s]) ** 2; }
    if (b / g.length > 60 && (best === null || a / b > best)) best = a / b;
  }
  return best;
}
/** 這頁長什麼樣（小指紋），用來分辨「還是同一張」和「換了一張」 */
const smC = canvas(1, 1), FW = 36, FH = 50;
function fingerprint(q) {
  const K = 4, W = FW * K, H = FH * K, M = homography(px(q, smC.width, smC.height), W, H), S = ctx(smC).getImageData(0, 0, smC.width, smC.height).data;
  const g = new Float32Array(FW * FH), v = new Float32Array(FW * FH);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = M[6] * x + M[7] * y + 1, X = Math.min(smC.width - 1, Math.max(0, Math.round((M[0] * x + M[1] * y + M[2]) / c))), Y = Math.min(smC.height - 1, Math.max(0, Math.round((M[3] * x + M[4] * y + M[5]) / c))), i = (Y * smC.width + X) * 4;
    g[((y / K) | 0) * FW + ((x / K) | 0)] += (S[i] + S[i + 1] + S[i + 2]) / (3 * K * K);
  }
  let e = 0; // 減掉附近的平均亮度，光線與陰影變化就不影響
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    let t = 0, n = 0; for (let b = Math.max(0, y - 4); b <= Math.min(FH - 1, y + 4); b++) for (let a = Math.max(0, x - 4); a <= Math.min(FW - 1, x + 4); a++) { t += g[b * FW + a]; n++; }
    e += (v[y * FW + x] = g[y * FW + x] - t / n) ** 2;
  }
  return { v, blank: Math.sqrt(e / v.length) < 2 };
}
/** 兩個指紋有多像（容許一格的錯位）。空白紙沒有特徵，兩張都空白就當同一張 */
function alike(A, B) {
  if (A.blank || B.blank) return A.blank && B.blank ? 1 : 0;
  let best = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    let ab = 0, aa = 0, bb = 0;
    for (let y = 2; y < FH - 2; y++) for (let x = 2; x < FW - 2; x++) { const a = A.v[y * FW + x], b = B.v[(y + dy) * FW + x + dx]; ab += a * b; aa += a * a; bb += b * b; }
    best = Math.max(best, ab / (Math.sqrt(aa * bb) || 1));
  }
  return best;
}

// ───────── 狀態
const docs = []; // 還沒送出的 [[page, …], …]；page = { id, w, h, q, auto, edited, sharp, src, url }，原圖在暫存櫃（存不進去才留在 blob）
const stat = { fps: 0, ms: 0, stream: '', err: '' };
let many = false, autoOn = true, stream = null, live = false, shooting = false, replacing = null, current = null, openDoc = false;
const pages = () => docs.flat();
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  live = id === 'cam'; window.scanBusy = live || id === 'edit' || pages().some(p => p.blob);
  if (id === 'home') outbox();
  if (live) loop();
}

// ───────── 相機
const video = $('video'), over = $('over');
async function openCamera() {
  const t = stream?.getVideoTracks()[0];
  if (t && t.readyState === 'live') { await video.play().catch(() => {}); return; }
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('這個瀏覽器不能直接開相機，請用下面的「改用手機相機拍」。');
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  video.srcObject = stream; await video.play();
  for (let i = 0; i < 40 && !video.videoWidth; i++) await sleep(50);
  stat.stream = `${video.videoWidth}×${video.videoHeight}`;
}
function closeCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; }
async function toCamera() {
  show('cam'); tip('相機啟動中'); badge(); lastPrint = null; still = null;
  try { await Promise.all([openCamera(), loadModel()]); }
  catch (e) {
    closeCamera(); stat.err = `${e.name}: ${e.message}`; show(pages().length ? 'review' : 'home');
    $('homeErr').textContent = e.name === 'NotAllowedError' ? '沒有相機權限。請到 iPhone「設定」→ Safari → 相機，改成「允許」後再試。' : `相機打不開：${e.message}`;
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && live) toCamera(); });

let audio; // 快門聲要在使用者點過之後才能響
function click() { try { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 1400; g.gain.setValueAtTime(.12, audio.currentTime); g.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .07); o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .08); } catch {} }
let tipText = '';
function tip(t, cls = '') { if (t + cls !== tipText) { tipText = t + cls; $('tip').textContent = t; $('tip').className = cls; } }

// ───────── 即時框邊與自動拍
let still = null, lastPrint = null, moved = false, latest = null, running = false;
async function loop() {
  if (running) return; running = true;
  let t0 = performance.now(), n = 0;
  while (live) {
    if (!session || !video.videoWidth || shooting || video.readyState < 2) { await sleep(60); continue; }
    try {
      const a = performance.now(); smC.width = 360; smC.height = Math.round(360 * video.videoHeight / video.videoWidth);
      ctx(smC).drawImage(video, 0, 0, smC.width, smC.height);
      const r = await detect(smC); stat.ms = stat.ms ? stat.ms * .9 + (performance.now() - a) * .1 : performance.now() - a;
      if (live && !shooting) await judge(r);
    } catch (e) { stat.err = String(e); }
    if (++n === 10) { stat.fps = n * 1000 / (performance.now() - t0); n = 0; t0 = performance.now(); }
    await sleep(30);
  }
  running = false;
}
async function judge({ q, score }) {
  const W = video.videoWidth, H = video.videoHeight, p = px(q, W, H), big = Math.max(W, H), now = performance.now(); latest = null;
  const rest = (t, cls) => { still = null; draw(null); prog(0); tip(t, cls); };
  if (score < .6) { moved = true; return rest('把文件放進畫面'); }
  const m = Math.min(...p.map(c => Math.min(c.x, c.y, W - c.x, H - c.y))) / Math.min(W, H);
  if (m < .012 || !paperLike(p)) { if (m < 0) moved = true; return rest('四個角都要入鏡', 'warn'); }
  if (area(q) < .16) return rest('靠近一點', 'warn');
  latest = q;
  // 穩不穩看的是移動速度，不是離起點多遠：手拿著慢慢飄也能拍
  const drift = still ? Math.max(...q.map((c, i) => dist({ x: c.x * W, y: c.y * H }, { x: still.q[i].x * W, y: still.q[i].y * H }))) / big : 1;
  if (drift > .022) { if (still && drift > .08) moved = true; still = { q, t: now, n: 1 }; draw(q, false); prog(0); return tip(autoOn ? '拿穩' : '對好了，按快門'); }
  q = latest = still.q = still.q.map((c, i) => ({ x: c.x + (q[i].x - c.x) * .4, y: c.y + (q[i].y - c.y) * .4 }));
  still.n++;
  if (!autoOn) { draw(q, true); return tip('對好了，按快門', 'go'); }
  if (lastPrint) {
    const same = alike(fingerprint(q), lastPrint); // 同一張約 0.7–0.8，換了一張約 0.1；沒動過時門檻放低，避免重複拍
    window.scanTest.log?.push([+same.toFixed(2), moved, docs.length]);
    if (same < .35) moved = true; // 紙被抽走或手伸進來
    if (same > (moved ? .58 : .45)) { still.t = now; draw(q, true); prog(0); return tip('拍好了，換下一張', 'go'); }
  }
  const k = Math.min(1, (now - still.t) / HOLD); draw(q, true); prog(k * 100); tip('拿穩，要拍了', 'go');
  if (k === 1 && still.n >= 4) await shoot(true);
}
const prog = v => $('shutter').style.setProperty('--p', v);
function draw(q, ok) {
  const b = over.getBoundingClientRect(), d = devicePixelRatio || 1, w = Math.round(b.width * d), h = Math.round(b.height * d);
  if (over.width !== w || over.height !== h) { over.width = w; over.height = h; }
  const x = over.getContext('2d'); x.clearRect(0, 0, w, h); if (!q) return;
  const f = Math.min(w / video.videoWidth, h / video.videoHeight), ox = (w - video.videoWidth * f) / 2, oy = (h - video.videoHeight * f) / 2;
  x.beginPath(); px(q, video.videoWidth * f, video.videoHeight * f).forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](p.x + ox, p.y + oy)); x.closePath();
  x.lineWidth = 4 * d; x.lineJoin = 'round'; x.strokeStyle = ok ? '#3ddc97' : '#fff'; x.fillStyle = ok ? 'rgba(61,220,151,.16)' : 'rgba(255,255,255,.08)'; x.fill(); x.stroke();
}
const FULL = [{ x: .04, y: .04 }, { x: .96, y: .04 }, { x: .96, y: .96 }, { x: .04, y: .96 }];
async function shoot(auto) {
  if (shooting || !video.videoWidth) return; shooting = true;
  try {
    // 連抓三格挑最清楚的，減少手震
    let best = null, spare = null; const q0 = latest || still?.q || FULL;
    for (let i = 0; i < 3; i++) {
      const c = spare || canvas(video.videoWidth, video.videoHeight); ctx(c).drawImage(video, 0, 0); const s = sharpness(c, q0);
      if (!best || (s ?? 0) > (best.s ?? 0)) { spare = best?.c; best = { c, s }; } else spare = c;
      if (i < 2) await sleep(70);
    }
    click(); $('flash').classList.remove('go'); void $('flash').offsetWidth; $('flash').classList.add('go');
    ctx(smC).drawImage(best.c, 0, 0, smC.width, smC.height);
    const r = await detect(smC), good = r.score > .6 && paperLike(px(r.q, best.c.width, best.c.height)), q = good ? r.q : q0;
    lastPrint = fingerprint(q); moved = false; still = null;
    await add(best.c, q, { auto, sharp: best.s, src: '即時' });
    for (const c of [best.c, spare]) if (c) c.width = c.height = 0; // iPhone 要主動釋放大畫布
    if (replacing === 'done') { replacing = null; toReview(); }
  } catch (e) { stat.err = String(e); tip('沒拍成功，再試一次', 'warn'); }
  shooting = false; prog(0);
}
async function add(c, q, info) {
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .93));
  if (!blob) throw new Error('存不下這張照片');
  const p = { id: newId(), blob, w: c.width, h: c.height, q: q.map(a => ({ x: Math.min(1, Math.max(0, a.x)), y: Math.min(1, Math.max(0, a.y)) })), edited: false, ...info };
  thumb(p, c);
  let d;
  if (replacing) { d = docs.find(d => d.includes(replacing)); d[d.indexOf(replacing)] = p; drop('pages', replacing.id).catch(() => {}); replacing = 'done'; }
  else if (many && openDoc) { d = docs.at(-1); d.push(p); }
  else { d = Object.assign([p], { id: newId(), t: Date.now() }); docs.push(d); openDoc = many; }
  badge(); await save(d, await blob.arrayBuffer(), p); return p;
}
/** 存進手機暫存櫃。給 buf 是新拍的那頁；不給就只更新順序與四角 */
async function save(d, buf, only) {
  try {
    for (const [n, p] of d.entries()) {
      if (p.blob && p !== only) continue;
      const old = p === only ? { buf } : await get('pages', p.id), { blob, ...info } = p;
      await put('pages', { ...info, buf: old.buf, doc: d.id, t: d.t, n });
    }
    if (only) only.blob = null;
  } catch (e) { stat.err = String(e); }
}
async function load() { // 上次沒送出的接回來
  const g = {}; for (const { buf, ...p } of await all('pages')) (g[p.doc] ||= []).push(p);
  for (const d of await all('docs')) delete g[d.id];
  for (const [id, d] of Object.entries(g).sort((a, b) => a[1][0].t - b[1][0].t)) docs.push(Object.assign(d.sort((a, b) => a.n - b.n), { id, t: d[0].t }));
}
function thumb(p, c) {
  const f = Math.min(1, 1000 / Math.max(c.width, c.height)), s = canvas(Math.round(c.width * f), Math.round(c.height * f)); ctx(s).drawImage(c, 0, 0, s.width, s.height);
  p.url = warp(s, p.q, 420).toDataURL('image/jpeg', .85);
}
function badge() {
  const n = pages().length, l = pages().at(-1); $('count').textContent = `${n} 頁`; $('last').style.backgroundImage = l ? `url(${l.url})` : '';
  $('modeOne').setAttribute('aria-pressed', !many); $('modeMany').setAttribute('aria-pressed', many); $('auto').setAttribute('aria-pressed', autoOn); $('auto').textContent = autoOn ? '自動' : '手動';
  $('nextDoc').hidden = !many; $('navPad').hidden = many;
}

// ───────── 檢查
function toReview() {
  replacing = null; const box = $('docs'); box.replaceChildren(); $('revTitle').textContent = `${docs.length} 份・${pages().length} 頁`;
  docs.forEach((d, i) => {
    const s = document.createElement('div'); s.className = 'doc'; const h = document.createElement('h3'); h.textContent = `第 ${i + 1} 份・${d.length} 頁`; const g = document.createElement('div'); g.className = 'grid';
    d.forEach((p, k) => { const b = document.createElement('button'), im = new Image(); im.src = p.url; im.alt = `第 ${i + 1} 份第 ${k + 1} 頁`; b.append(im); if (p.sharp !== null && p.sharp < BLUR) { b.className = 'blur'; const t = document.createElement('i'); t.textContent = '有點糊'; b.append(t); } b.onclick = () => openPage(p); g.append(b); });
    s.append(h, g); box.append(s);
  });
  $('send').textContent = `送出 ${docs.length} 份`;
  if (!docs.length) { closeCamera(); show('home'); } else show('review');
}
let src = null, drag = -1, outURL = null;
async function decode(p) { const b = await createImageBitmap(p.blob || new Blob([(await get('pages', p.id)).buf], { type: 'image/jpeg' })), c = canvas(b.width, b.height); ctx(c).drawImage(b, 0, 0); b.close(); return c; }
async function openPage(p) { current = p; show('edit'); tab(false); $('outBox').className = 'wait'; src = await decode(p); render(); }
function render(limit = 1800) {
  $('outBox').classList.add('wait');
  return new Promise(done => setTimeout(() => { if (!src) return done(); warp(src, current.q, limit).toBlob(b => { if (outURL) URL.revokeObjectURL(outURL); current.out = b; $('out').onload = done; $('out').src = outURL = URL.createObjectURL(b); $('outBox').classList.remove('wait'); }, 'image/jpeg', .9); }, 30));
}
function tab(crop) { $('tabCrop').setAttribute('aria-pressed', crop); $('tabOut').setAttribute('aria-pressed', !crop); $('cropBox').hidden = !crop; $('outBox').hidden = crop; $('outBox').classList.remove('big'); $('zoom').textContent = '放大看'; if (crop) paint(); }
const crop = $('crop');
function fit() { const b = crop.getBoundingClientRect(), d = devicePixelRatio || 1, pad = 26 * d; crop.width = b.width * d; crop.height = b.height * d; const f = Math.min((crop.width - pad * 2) / src.width, (crop.height - pad * 2) / src.height); return { f, d, ox: (crop.width - src.width * f) / 2, oy: (crop.height - src.height * f) / 2 }; }
function paint() {
  if (!src) return; const { f, d, ox, oy } = fit(), x = crop.getContext('2d'), p = px(current.q, src.width * f, src.height * f).map(a => ({ x: a.x + ox, y: a.y + oy }));
  x.drawImage(src, ox, oy, src.width * f, src.height * f); x.fillStyle = 'rgba(0,0,0,.45)'; x.beginPath(); x.rect(0, 0, crop.width, crop.height); p.forEach((a, i) => x[i ? 'lineTo' : 'moveTo'](a.x, a.y)); x.closePath(); x.fill('evenodd');
  x.strokeStyle = '#3ddc97'; x.lineWidth = 3 * d; x.beginPath(); p.forEach((a, i) => x[i ? 'lineTo' : 'moveTo'](a.x, a.y)); x.closePath(); x.stroke();
  p.forEach((a, i) => { x.beginPath(); x.arc(a.x, a.y, (i === drag ? 9 : 13) * d, 0, 7); x.fillStyle = i === drag ? 'transparent' : '#fff'; x.fill(); x.stroke(); });
  const L = $('loupe'); L.hidden = drag < 0; if (drag < 0) return;
  const c = current.q[drag], l = L.getContext('2d'), z = Math.max(60, Math.max(src.width, src.height) / 14); L.className = c.x < .5 ? 'r' : ''; l.fillStyle = '#14181b'; l.fillRect(0, 0, 240, 240);
  l.drawImage(src, c.x * src.width - z / 2, c.y * src.height - z / 2, z, z, 0, 0, 240, 240); l.strokeStyle = '#3ddc97'; l.lineWidth = 3; l.beginPath(); l.moveTo(120, 90); l.lineTo(120, 150); l.moveTo(90, 120); l.lineTo(150, 120); l.stroke();
}
let grab = null;
crop.addEventListener('pointerdown', e => { if (!src) return; const { f, d, ox, oy } = fit(), b = crop.getBoundingClientRect(), t = { x: (e.clientX - b.left) * d, y: (e.clientY - b.top) * d }, p = px(current.q, src.width * f, src.height * f).map(a => dist({ x: a.x + ox, y: a.y + oy }, t)); const i = p.indexOf(Math.min(...p)); if (p[i] < 60 * d) { drag = i; grab = { x: e.clientX, y: e.clientY, c: { ...current.q[i] }, s: d / f }; crop.setPointerCapture(e.pointerId); } paint(); });
crop.addEventListener('pointermove', e => { if (drag < 0) return; const c = (v) => Math.min(1, Math.max(0, v)); current.q[drag] = { x: c(grab.c.x + (e.clientX - grab.x) * grab.s / src.width), y: c(grab.c.y + (e.clientY - grab.y) * grab.s / src.height) }; current.edited = true; paint(); });
for (const t of ['pointerup', 'pointercancel']) crop.addEventListener(t, () => { if (drag >= 0) { drag = -1; paint(); thumb(current, src); save(docs.find(d => d.includes(current))); } });
function leave() { if (src) src.width = src.height = 0; src = null; current = null; toReview(); }

// ───────── 送出與進度
async function send() {
  if (!KEY) { alert('這支手機還沒配對。請用相機掃描家裡電腦上的配對 QR code，再回來送出；照片會留在手機裡。'); return; }
  $('send').disabled = true;
  try {
    for (const d of [...docs]) {
      if (d.some(p => p.blob)) await rescue(d);
      await save(d); // 順序以送出當下為準
      await put('docs', { id: d.id, t: d.t, pages: d.length, url: d[0].url, state: 'send' });
      docs.splice(docs.indexOf(d), 1);
    }
    openDoc = false; badge(); closeCamera(); show('home'); pump();
  } catch (e) { stat.err = String(e); alert('手機空間不足，這幾份還沒送出。請先清出一些空間再試。'); }
  $('send').disabled = false;
}
async function rescue(d) { for (const p of d) if (p.blob) { const { blob, ...info } = p; await put('pages', { ...info, buf: await blob.arrayBuffer(), doc: d.id, t: d.t, n: d.indexOf(p) }); p.blob = null; } }
const LABEL = { send: '等待傳送', work: '家裡處理中', done: '已入庫', fail: '處理失敗，原圖已在家裡電腦' };
async function outbox() {
  const list = await all('docs').catch(() => []), n = pages().length, wait = list.filter(d => d.state === 'send').length, work = list.filter(d => d.state === 'work').length;
  $('resume').hidden = !n; $('resume').textContent = `檢查並送出（${n} 頁）`; $('start').textContent = n ? '繼續掃描' : '開始掃描'; $('start').className = n ? '' : 'primary'; $('unpaired').hidden = !!KEY; $('find').hidden = !FIND; if (FIND) $('find').href = FIND;
  $('status').textContent = { send: `傳送中 ${box.sent + 1}／${box.total} 頁，請不要關掉這一頁`, wait: '已傳回家，可以關掉了', retry: '連不到家裡電腦，會自動再試', key: '配對碼不對，請重新掃描配對 QR code', full: '家裡電腦的收件空間滿了' }[box.state] || '';
  if (box.state === 'retry' && !wait && work) $('status').textContent = '已傳回家，暫時查不到進度';
  $('status').className = box.state;
  $('sent').replaceChildren(...list.sort((a, b) => b.t - a.t).map(d => {
    const r = document.createElement('li'), im = new Image(), t = document.createElement('span'), s = document.createElement('b'), w = new Date(d.t); im.src = d.url; im.alt = '';
    t.textContent = `${w.getMonth() + 1}/${w.getDate()} ${w.getHours()}:${String(w.getMinutes()).padStart(2, '0')}・${d.pages} 頁`; s.textContent = LABEL[d.state]; s.className = d.state; r.append(im, t, s); return r;
  }));
}
box.onchange = () => { outbox(); if (box.state === 'idle') tidy().catch(() => {}); };

// ───────── 報告（不含任何影像或文件內容）
function reportText() {
  const p = pages(), ua = navigator.userAgent.match(/(iPhone|iPad|Android|Windows|Mac)[^)]*/)?.[0] || '';
  return [`紙本掃描 v${APP_V}`, `裝置：${ua}${navigator.standalone ? '（主畫面）' : ''}`, `相機畫面：${stat.stream || '沒用到'}`, `框邊速度：每秒 ${stat.fps.toFixed(1)} 次，一次 ${stat.ms.toFixed(0)} 毫秒`,
    `共 ${docs.length} 份 ${p.length} 頁：自動 ${p.filter(a => a.auto).length}、手動 ${p.filter(a => !a.auto).length}，改過邊框 ${p.filter(a => a.edited).length}`, '',
    ...p.map((a, i) => `${i + 1}. ${a.src} ${a.w}×${a.h}${a.auto ? ' 自動' : ''} 清晰度 ${a.sharp === null ? '空白' : a.sharp.toFixed(2)}${a.edited ? ' 改過邊框' : ''}`), stat.err ? `\n錯誤：${stat.err}` : '', box.error ? `\n連線：${box.error}` : ''].join('\n').trim();
}

// ───────── 接線
$('start').onclick = () => { $('homeErr').textContent = ''; audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); toCamera(); };
$('native').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return; $('homeErr').textContent = '處理中';
  try {
    await loadModel(); const im = new Image(), u = URL.createObjectURL(file); im.src = u; await im.decode();
    const f = Math.min(1, 4000 / Math.max(im.naturalWidth, im.naturalHeight)), c = canvas(Math.round(im.naturalWidth * f), Math.round(im.naturalHeight * f)); ctx(c).drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
    const r = await detect(c), q = r.score > .6 && paperLike(px(r.q, c.width, c.height)) ? r.q : FULL; await add(c, q, { auto: false, sharp: sharpness(c, q), src: '手機相機' }); c.width = c.height = 0; $('homeErr').textContent = ''; toReview();
  } catch (x) { stat.err = String(x); $('homeErr').textContent = '這張照片讀不出來，請再拍一次。'; }
};
$('shutter').onclick = () => shoot(false);
$('auto').onclick = () => { autoOn = !autoOn; still = null; prog(0); badge(); };
$('modeOne').onclick = () => { many = false; openDoc = false; badge(); };
$('modeMany').onclick = () => { many = true; openDoc = false; badge(); };
$('nextDoc').onclick = () => { openDoc = false; lastPrint = null; tip('下一份，請放上第一頁', 'go'); };
$('toReview').onclick = () => { if (pages().length) toReview(); };
$('camClose').onclick = () => { closeCamera(); replacing = null; pages().length ? toReview() : show('home'); };
$('more').onclick = toCamera;
$('clear').onclick = () => { if (confirm('刪除全部還沒送出的頁面？')) { for (const p of pages()) drop('pages', p.id).catch(() => {}); docs.length = 0; openDoc = false; toReview(); } };
$('editBack').onclick = leave;
$('del').onclick = () => { if (!confirm('刪除這一頁？')) return; const d = docs.find(d => d.includes(current)); d.splice(d.indexOf(current), 1); drop('pages', current.id).catch(() => {}); if (!d.length) { docs.splice(docs.indexOf(d), 1); openDoc = false; } else save(d); leave(); };
$('retake').onclick = () => { replacing = current; if (src) src.width = src.height = 0; src = null; current = null; toCamera(); };
$('tabOut').onclick = () => { tab(false); render(); };
$('tabCrop').onclick = () => tab(true);
$('zoom').onclick = async () => { if (!$('cropBox').hidden) tab(false); const big = !$('outBox').classList.contains('big'); $('zoom').textContent = big ? '縮回去' : '放大看'; if (big) await render(3800); $('outBox').classList.toggle('big', big); };
$('save').onclick = async () => { await render(3800); const f = new File([current.out], '掃描.jpg', { type: 'image/jpeg' }); if (navigator.canShare?.({ files: [f] })) navigator.share({ files: [f] }).catch(() => {}); else Object.assign(document.createElement('a'), { href: outURL, download: '掃描.jpg' }).click(); };
$('version').onclick = () => { $('repText').textContent = reportText(); show('rep'); };
$('repBack').onclick = () => show('home');
$('send').onclick = send; $('resume').onclick = toReview;
$('copy').onclick = async () => { try { await navigator.clipboard.writeText(reportText()); $('copy').textContent = '已複製'; } catch { $('copy').textContent = '請長按上方文字複製'; } setTimeout(() => $('copy').textContent = '複製報告', 1800); };
document.addEventListener('gesturestart', e => e.preventDefault());
window.addEventListener('resize', () => { if (!$('cropBox').hidden) paint(); });
badge(); loadModel().catch(() => {});
window.scanTest = { docs, stat, reportText, box, all }; // 自動測試用
load().catch(e => { stat.err = String(e); }).then(() => { outbox(); pump(); });
