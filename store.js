// 手機裡的暫存櫃（IndexedDB）與送件。照片一拍就存，確認入庫後才刪。
import { DOOR } from './door.js?v=3';

export const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ───────── 暫存櫃：pages = 每頁原圖與四角，docs = 已按送出的每一份
let opened;
const db = () => opened ||= new Promise((ok, no) => {
  const r = indexedDB.open('paperscan', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('pages', { keyPath: 'id' }).createIndex('doc', 'doc'); r.result.createObjectStore('docs', { keyPath: 'id' }); };
  r.onsuccess = () => { r.result.onclose = () => { opened = null; }; ok(r.result); };
  r.onerror = () => { opened = null; no(r.error); };
});
async function run(store, mode, fn) {
  const t = (await db()).transaction(store, mode);
  return new Promise((ok, no) => { const q = fn(t.objectStore(store)); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error || new Error('手機暫存空間不足')); });
}
export const put = (s, v) => run(s, 'readwrite', o => o.put(v));
export const get = (s, k) => run(s, 'readonly', o => o.get(k));
export const all = s => run(s, 'readonly', o => o.getAll());
export const drop = (s, k) => run(s, 'readwrite', o => o.delete(k));
const pagesOf = async id => (await run('pages', 'readonly', o => o.index('doc').getAll(id))).sort((a, b) => a.n - b.n);

// ───────── 配對碼：在網址 # 後面（不會送到 GitHub），留在網址上，加入主畫面才帶得走
// k 投件用、f 找文件的家中位址、r 找文件用的讀取碼
const hash = new URLSearchParams(location.hash.slice(1)), mine = {};
for (const n of ['k', 'f', 'r']) { let v = hash.get(n); try { if (v) localStorage.setItem(n, v); v ||= localStorage.getItem(n); } catch {} if (v) mine[n] = v; }
export const KEY = mine.k || '';
export const FIND = mine.r && /^[\w.-]+:\d+$/.test(mine.f || '') ? `http://${mine.f}/#r=${encodeURIComponent(mine.r)}` : '';
if (Object.keys(mine).some(n => !hash.get(n))) history.replaceState(null, '', location.pathname + location.search + '#' + Object.entries(mine).map(e => e.join('=')).join('&'));

// ───────── 上鎖：每頁一把新鑰匙，用家裡的公開鎖頭包住
const MAGIC = new TextEncoder().encode('PS1\n');
let door;
async function seal(head, buf) {
  door ||= await crypto.subtle.importKey('spki', Uint8Array.from(atob(DOOR), c => c.charCodeAt(0)), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, door, await crypto.subtle.exportKey('raw', key));
  const h = new TextEncoder().encode(JSON.stringify(head)), plain = new Uint8Array(4 + h.length + buf.byteLength);
  new DataView(plain.buffer).setUint32(0, h.length, true); plain.set(h, 4); plain.set(new Uint8Array(buf), 4 + h.length);
  return new Blob([MAGIC, wrapped, iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: MAGIC }, key, plain)]);
}

// ───────── 送件
let origin = '';
async function home() { // 家裡的通道網址會換，每次連不上就重新問
  if (origin) return origin;
  const t = await (await fetch('config.js?t=' + Date.now(), { cache: 'no-store' })).text();
  return origin = t.match(/VAULT_ORIGIN\s*=\s*"(https?:\/\/[^"]+)"/)?.[1] || '';
}
async function post(path, body) {
  const at = await home(); if (!at) throw new Error('offline');
  const c = new AbortController(), timer = setTimeout(() => c.abort(), 120000);
  try {
    const r = await fetch(at + path, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, signal: c.signal });
    if (r.status === 403) throw Object.assign(new Error('key'), { stop: 'key' });
    if (r.status === 507) throw Object.assign(new Error('full'), { stop: 'full' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) { if (!e.stop) origin = ''; throw e; } finally { clearTimeout(timer); }
}

export const box = { state: 'idle', sent: 0, total: 0, onchange() {} }; // idle｜send｜wait（家裡處理中）｜retry｜key｜full
const say = (state, x = {}) => { Object.assign(box, { state }, x); box.onchange(); };
let running = false, nudge = null;
/** 有東西要送就送、送完就追進度，直到全部入庫。可以隨便叫，同時只會跑一個。 */
export async function pump() {
  if (nudge) nudge();
  if (running || !KEY) return; running = true;
  let wait = 4, wake = null;
  const rest = s => Promise.race([sleep(s * 1000), new Promise(r => { nudge = r; })]).then(() => { nudge = null; });
  try {
    for (;;) {
      const docs = (await all('docs')).sort((a, b) => a.t - b.t), todo = docs.filter(d => d.state === 'send'), work = docs.filter(d => d.state === 'work');
      if (!todo.length && !work.length) { say('idle'); break; }
      if (document.hidden) { await rest(5); continue; }
      try {
        if (todo.length) {
          wake ||= await navigator.wakeLock?.request('screen').catch(() => null);
          const total = todo.reduce((s, d) => s + d.pages, 0); let sent = 0;
          for (const d of todo) {
            for (const p of await pagesOf(d.id)) {
              say('send', { sent, total });
              if (!p.sent) { await post('/pages', await seal({ k: KEY, doc: d.id, page: p.n, pages: d.pages, t: d.t, q: p.q.map(c => [c.x, c.y]) }, p.buf)); await put('pages', { ...p, sent: true }); }
              sent++;
            }
            await put('docs', { ...d, state: 'work' });
          }
          say('wait');
        } else {
          wake?.release().catch(() => {}); wake = null; say('wait');
          const { docs: s } = await post('/state', JSON.stringify({ docs: work.map(d => d.id) }));
          for (const d of work) {
            if (s[d.id] === 'done') { await put('docs', { ...d, state: 'done' }); for (const p of await pagesOf(d.id)) await drop('pages', p.id); }
            else if (s[d.id] === 'fail') await put('docs', { ...d, state: 'fail' });
            else if (s[d.id] === 'none' || s[d.id] === 'part') { for (const p of await pagesOf(d.id)) await put('pages', { ...p, sent: false }); await put('docs', { ...d, state: 'send' }); } // 家裡沒收齊，重送
          }
          box.onchange(); await rest(4);
        }
        wait = 4;
      } catch (e) {
        if (e.stop) { say(e.stop); break; }
        box.error = String(e); say('retry'); await rest(wait); wait = Math.min(60, wait * 2);
      }
    }
  } catch (e) { box.error = String(e); say('retry'); } finally { running = false; wake?.release().catch(() => {}); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) pump(); });
window.addEventListener('online', () => pump());

/** 清掉舊紀錄：入庫的只留最近 12 筆 */
export async function tidy() {
  const done = (await all('docs')).filter(d => d.state === 'done').sort((a, b) => b.t - a.t);
  for (const d of done.slice(12)) await drop('docs', d.id);
}
