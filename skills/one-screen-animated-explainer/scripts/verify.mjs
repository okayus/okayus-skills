#!/usr/bin/env node
/* ============================================================
   動く図のページの自動検証 (scripts/verify.mjs)

   ヘッドレスの Chrome を DevTools Protocol で直接動かす（npm の依存なし。Node 22 以上、Chrome か Chromium が要る）。
   ページを開いて次を測る。
     ・JS のエラー（読み込み時の構文エラー、各場面・各段階の例外、console.error）と、読み込みに失敗した同じサイトの資源
       （別のオリジンの資源＝Web フォントなどは注意だけ。ネットワークの無い環境でも測れるように）
     ・1画面版で、各場面の全段階が舞台に収まるか（縦・横のはみ出しと、最も余裕のない場面の余り）
     ・1画面版の上部バーの中身が、どの場面でもバーの外へ出ていないか（凡例を隠したときは注記）
     ・時刻送り: 各場面の各段階で ts を 0〜20 秒まで 0.05 秒刻みに進めて frame を呼び、途中で例外が出ないか
       （止めたときと、動いているが速さ 0 のときの 2 回。段階に入って数秒後にだけ通る分岐の例外を拾う）
     ・SVG の要素に、どの CSS にも無いクラス（f-/s-/t-/w の綴り違い）が付いていないか（付いていると色や線が描かれない）
     ・本文の字数の目安（段階の本文 160 字、リード 110 字、補足 1 段落 140 字）を超える所（注意）
     ・同じサイトのリンクの行き先（ファイルと #id）
     ・縦読み版（390x844）で横スクロールが出ないか、場面から横にはみ出す要素がないか
   使い方（ページはこのディレクトリの中のパスで渡す。--root で配る根を変えられる）:
     node verify.mjs pages/01-intro.html [pages/02-...html ...]
       --root DIR     配る根（既定は今のディレクトリ）。ページのリンクと資源はここから配る
       --sizes all    1画面版を 4 つの大きさで測る（既定は 1920x880 と 1280x688。1280x688 が舞台の最も小さくなる条件）
       --no-phone     縦読み版の検査を省く
       --nav          段階を飛んで来たときの見た目を、順に進めたときと比べる（onStep が差分で書かれていないか。注意）
       --overlap      各段階で時刻を 15 秒まで進めながら、止まっている文字どうしの重なり・動く札の四角が隠す文字・図の外へ出た文字を調べる（注意）
       --shots DIR    1920x880 の各場面と、縦読み版の場面ごとの写真を DIR に置く（DIR はプロジェクトの外の一時置き場に）
       --all-steps    --shots のとき、段階のある場面は全段階を撮る
       --at N.K@T,…   場面 N の段階 K（1 始まり）に入って T 秒後の姿を撮る（--shots の DIR に置く。何度でも書ける）。
                      動く札の止まる位置や、途中で書き換わる文字は、段階に入った直後の写真には写らないため
       --paused       --at の写真を、動きを止めたときの姿で撮る（時刻は進めない。止めた人と動きを減らす設定の人が見る、
                      段階に入った時点の姿。--at の秒は無視して段階ごとに 1 枚）
       --dark         ダークモード（prefers-color-scheme: dark）で測る・撮る
   環境変数 CHROME で Chrome の実行ファイルを指定できる。終了コード: エラーかはみ出しがあれば 1
   ============================================================ */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

if (typeof WebSocket === 'undefined') { console.error('Node 22 以上が要る（組み込みの WebSocket を使う）'); process.exit(2); }

const args = process.argv.slice(2);
const opt = { root: process.cwd(), sizes: 'two', phone: true, nav: false, overlap: false, shots: null, allSteps: false, at: [], paused: false, dark: false, pages: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--root') opt.root = path.resolve(args[++i]);
  else if (a === '--sizes') opt.sizes = args[++i];
  else if (a === '--no-phone') opt.phone = false;
  else if (a === '--nav') opt.nav = true;
  else if (a === '--overlap') opt.overlap = true;
  else if (a === '--shots') opt.shots = path.resolve(args[++i]);
  else if (a === '--all-steps') opt.allSteps = true;
  else if (a === '--at') {
    const m = /^(\d+)(?:\.(\d+))?@([\d.,]+)$/.exec(args[++i] || '');
    if (!m) { console.error('--at は 場面.段階@秒,秒 の形（例 --at 2.3@0,1.5,3）'); process.exit(2); }
    opt.at.push({ scene: Number(m[1]), step: Number(m[2] || 1), times: m[3].split(',').filter(Boolean).map(Number) });
  }
  else if (a === '--paused') opt.paused = true;
  else if (a === '--dark') opt.dark = true;
  else opt.pages.push(a);
}
if (!opt.pages.length) { console.error('usage: node verify.mjs [--root DIR] [--nav] [--overlap] [--shots DIR [--all-steps]] [--at N.K@T,…] <page.html>...'); process.exit(2); }
if (opt.at.length && !opt.shots) { console.error('--at には --shots DIR も要る'); process.exit(2); }
const ROOT = opt.root;
const DESKTOP = opt.sizes === 'all' ? [[1920, 880], [1536, 730], [1366, 657], [1280, 688]] : [[1920, 880], [1280, 688]];
const PHONE = [390, 844];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 静的配信 ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (path.relative(ROOT, file).startsWith('..')) { res.writeHead(403); return res.end(); }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() }));
  });
}

/* ---------- Chrome の起動 ---------- */
function chromeBin() {
  if (process.env.CHROME) return process.env.CHROME;
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const n of names) { const f = path.join(dir, n); if (fs.existsSync(f)) return f; }
  }
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return fs.existsSync(mac) ? mac : 'google-chrome';
}
function launchChrome() {
  return new Promise((resolve, reject) => {
    // プロファイルは os.tmpdir() に作り、Chrome が終わってから消す（消し忘れると実行のたびに一時置き場に溜まる）。
    // TMPDIR を長いパスにすると "Socket path too long" で起動しないことがある
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-chrome-'));
    const ps = spawn(chromeBin(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
      '--remote-debugging-port=0', '--user-data-dir=' + dir, '--window-size=1920,1080', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const gone = new Promise((res) => ps.on('exit', () => {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { console.error('Chrome のプロファイルを消せない: ' + e.message); }
      res();
    }));
    const kill = () => { ps.kill(); setTimeout(() => ps.kill('SIGKILL'), 5000).unref(); return gone; };
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, () => { kill().then(() => process.exit(128 + os.constants.signals[sig])); });
    let buf = '', done = false;
    const timer = setTimeout(() => { if (!done) { done = true; kill().then(() => reject(new Error('Chrome が起動しない: ' + buf.slice(-400)))); } }, 15000);
    ps.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(new Error('Chrome を起動できない（CHROME で実行ファイルを指定する）: ' + e.message)); } });
    ps.stderr.on('data', (d) => {
      buf += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m && !done) { done = true; clearTimeout(timer); resolve({ ws: m[1], kill }); }
    });
    ps.on('exit', () => { if (!done) { done = true; clearTimeout(timer); reject(new Error('Chrome が終了した: ' + buf.slice(-400))); } });
  });
}

/* ---------- DevTools Protocol の小さなクライアント ---------- */
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.handlers = []; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(e));
      this.ws.addEventListener('close', () => { for (const p of this.pending.values()) p.rej(new Error('DevTools の接続が切れた')); this.pending.clear(); });
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
        } else if (msg.method) this.handlers.forEach((h) => h(msg));
      });
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    if (this.ws.readyState !== 1) return Promise.reject(new Error('DevTools の接続が切れた'));
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  on(fn) { this.handlers.push(fn); }
  off(fn) { this.handlers = this.handlers.filter((h) => h !== fn); }
  close() { try { this.ws.close(); } catch (e) { /* 無視 */ } }
}

/* ============================================================
   ページの中で動かす計測。関数を文字列にしてページに送る（Node の変数は使えない）
   ============================================================ */
/* 読み込みの前に仕込む: エラーを window.__errs に集め、どこで起きたか（window.__pos）を添える */
function hook() {
  window.__errs = [];
  window.__pos = '読み込み';
  const push = (kind, msg) => { if (window.__errs.length < 40) window.__errs.push({ kind, pos: window.__pos, msg: String(msg).slice(0, 300) }); };
  const ce = console.error.bind(console);
  console.error = (...a) => { push('console.error', a.map((x) => (x && x.stack) ? x.stack.split('\n').slice(0, 2).join(' ') : (typeof x === 'object' ? JSON.stringify(x) : x)).join(' ')); ce(...a); };
  window.addEventListener('error', (e) => push('error', (e.message || '') + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno : '')));
  window.addEventListener('unhandledrejection', (e) => push('unhandledrejection', (e.reason && e.reason.message) || e.reason));
}

/* 1画面版: 各場面の全段階で、場面のはみ出しと余り（論理 px）を測る。段階は説明欄の「次へ」（data-measure="next"）を押して進める */
async function measureDesktop() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = document.documentElement, cs = getComputedStyle(root);
  const scenes = [...document.querySelectorAll('section.scene')];
  const res = { fit: root.classList.contains('fit'), s: cs.getPropertyValue('--s').trim(), W: cs.getPropertyValue('--W').trim(), H: cs.getPropertyValue('--H').trim(), scenes: [] };
  if (!scenes.length) { res.plain = true; res.over = root.scrollHeight - root.clientHeight; res.overX = root.scrollWidth - root.clientWidth; return res; }
  if (!res.fit) return res;
  const show = async (i) => {
    const tab = document.querySelector('.tabs [data-go="' + i + '"]');
    if (tab) tab.click(); else if (window.oneScreen) window.oneScreen.show(i);
    await wait(80);
  };
  // 上部バー: 中の要素がバーの外へ出ていないか（論理 px で 2px まで許す）。今の場面のタブは太字で幅が変わるので場面ごとに測る
  const bs = Number(res.s) || 1, barProbs = new Map(), folded = new Set();
  const barCheck = (id) => {
    const bar = document.querySelector('.topbar');
    if (!bar) return;
    const br = bar.getBoundingClientRect(), outs = [];
    if (bar.scrollWidth > bar.clientWidth + 2) barProbs.set('バーが横に ' + (bar.scrollWidth - bar.clientWidth) + 'px あふれる', id);
    for (const el of bar.querySelectorAll('*')) {
      if (outs.some((o) => o.contains(el))) continue;
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || st.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const dy = Math.max(br.top - r.top, r.bottom - br.bottom) / bs, dx = Math.max(br.left - r.left, r.right - br.right) / bs;
      if (dy <= 2 && dx <= 2) continue;
      outs.push(el);
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
      const key = el.tagName.toLowerCase() + (cls ? '.' + cls : '') + '「' + el.textContent.trim().slice(0, 12) + '」が' + (dy > 2 ? '縦に ' + Math.round(dy) + 'px' : '') + (dx > 2 ? '横に ' + Math.round(dx) + 'px' : '') + ' 出る';
      if (!barProbs.has(key)) barProbs.set(key, id);
    }
    if (document.querySelector('.topbar-key.folded')) folded.add(id);
  };
  // はみ出し（scrollHeight − clientHeight）と、場面を中身の高さにしたときの余り
  const gauge = (s) => {
    const avail = s.clientHeight, over = s.scrollHeight - s.clientHeight, overX = s.scrollWidth - s.clientWidth;
    s.style.bottom = 'auto';
    const natural = s.offsetHeight;
    s.style.bottom = '';
    return { over, overX, slack: Math.round(avail - natural) };
  };
  for (let i = 0; i < scenes.length; i++) {
    window.__pos = scenes[i].id;
    await show(i);
    const s = scenes[i];
    barCheck(s.id || 'scene' + i);
    let worst = { ...gauge(s), at: '' }, steps = 0;
    const next = s.querySelector('[data-measure="next"]');
    if (next) {
      for (let k = 0; k < 80; k++) {
        window.__pos = s.id + ' 段階' + (k + 1);
        const g = gauge(s);
        if (g.slack < worst.slack || g.over > worst.over || g.overX > worst.overX) worst = { ...g, at: '段階' + (k + 1) };
        steps = k + 1;
        if (next.disabled) break;
        next.click();
        await wait(45);
      }
      const reset = s.querySelector('.st-reset'); if (reset) reset.click();
    }
    res.scenes.push({ id: s.id || 'scene' + i, tab: s.dataset.tab || '', steps, ...worst });
  }
  await show(0);
  res.bar = { probs: [...barProbs].map(([p, id]) => p + '（' + id + '）'), folded: [...folded] };
  return res;
}

/* 時刻送り: 各場面の各段階で ts を 0.05 秒刻みに 20 秒まで進めて frame を呼ぶ。止めたときと、動いているが速さ 0 のときの 2 回 */
async function sweep() {
  const os = window.oneScreen;
  if (!os) return [];
  const DT = 0.05, K = 400, out = [];
  for (const play of [false, true]) {
    os.motion.playing = play; os.motion.speed = play ? 0 : 1;
    for (let i = 0; i < os.count; i++) {
      const ctx = os.ctx(i);
      if (!ctx || !ctx.def || !ctx.def.frame) continue;
      os.show(i);
      await new Promise((r) => setTimeout(r, 20));
      const N = ctx.steps ? ctx.steps.length : 1;
      for (let s = 0; s < N; s++) {
        window.__pos = ctx.id + (ctx.steps ? ' 段階' + (s + 1) : '') + ' 時刻送り' + (play ? '（動かして）' : '（止めて）');
        if (ctx.steps) ctx.goStep(s);
        const t0 = ctx.t;
        let k = 1;
        try {
          for (; k <= K; k++) { ctx.ts = k * DT; ctx.t = t0 + k * DT; ctx.def.frame(ctx, ctx.t, DT); }
          ctx.def.frame(ctx, ctx.t, 0);
        } catch (e) {
          out.push(ctx.id + (ctx.steps ? ' 段階' + (s + 1) : '') + ' ' + (k * DT).toFixed(2) + '秒' + (play ? '（動かして）' : '（止めて）') + ': ' + ((e && e.message) || e));
        }
      }
      if (ctx.steps) ctx.goStep(0);
    }
  }
  os.motion.playing = false; os.motion.speed = 1;
  return out;
}

/* 段階の行き来: 順に進めたときの見た目と、別の段階から飛んできたときの見た目を比べる。
   見た目は、見えている要素の並び（hide クラス・display・opacity）と文字だけで要約する（位置は積み上げで変わるので比べない） */
async function nav() {
  const os = window.oneScreen;
  if (!os) return [];
  os.motion.playing = false;
  const out = [];
  const hidden = (e, root) => { for (let a = e; a && a !== root; a = a.parentNode) { if (a.classList && a.classList.contains('hide')) return true; const st = a.style; if (st && (st.display === 'none' || st.visibility === 'hidden' || (st.opacity !== '' && Number(st.opacity) < 0.02))) return true; } return false; };
  const sum = (ctx) => { const root = ctx.svg; if (!root) return []; return [...root.querySelectorAll('*')].filter((e) => !e.closest('defs') && !hidden(e, root)).map((e) => e.tagName + (e.tagName === 'text' ? '「' + e.textContent.slice(0, 40) + '」' : '') + (e.id ? '#' + e.id : '')); };
  const draw = (ctx, s) => { ctx.goStep(s); ctx.ts = 0; if (ctx.def.frame) ctx.def.frame(ctx, ctx.t, 0); };
  for (let i = 0; i < os.count; i++) {
    const ctx = os.ctx(i);
    if (!ctx || !ctx.steps || ctx.steps.length < 2) continue;
    os.show(i);
    await new Promise((r) => setTimeout(r, 20));
    const N = ctx.steps.length, seq = [];
    try {
      for (let s = 0; s < N; s++) { draw(ctx, s); seq.push(sum(ctx)); }
      for (let s = 0; s < N; s++) {
        for (const from of [...new Set([N - 1, 0, s + 1, s - 2].filter((f) => f >= 0 && f < N && f !== s && f !== s - 1))]) {
          draw(ctx, from); ctx.ts = 3; if (ctx.def.frame) ctx.def.frame(ctx, ctx.t + 3, 0.05);
          draw(ctx, s);
          const now = sum(ctx), a = seq[s];
          let q = 0; while (q < a.length && q < now.length && a[q] === now[q]) q++;
          if (q === a.length && q === now.length) continue;
          const what = a.length !== now.length ? '見えている要素 ' + a.length + ' 個 → ' + now.length + ' 個' : '見えている要素が違う';
          out.push(ctx.id + ' 段階' + (s + 1) + '（段階' + (from + 1) + 'から）: ' + what + '。最初の違い: ' + (a[q] || '（無い）') + ' → ' + (now[q] || '（無い）'));
        }
      }
    } catch (e) { out.push(ctx.id + ': 比べる途中で例外 ' + ((e && e.message) || e)); }
    ctx.goStep(0);
  }
  return out;
}

/* 文字の重なり: 各段階で ts を 0.05 秒刻みに 15 秒まで進め、0.25 秒ごとに見えている SVG の文字の枠を測る。拾うのは
     ・止まっている文字どうしの重なり（どちらかが段階のどこかで動くもの＝動く札の最初の位置か止まる位置、
       またはどちらも動かず、下の文字が上に描いた物に全部は隠されていないもの）
     ・止まっている「動く四角」（塗りのある rect。札の下地）が、それより下に描いた文字の 25% 以上を覆うもの
     ・図（viewBox）の外へ 2px より出た文字
   通り過ぎる途中の重なりは拾わない。止めたときと、動いているが速さ 0 のときの 2 回調べる */
async function overlap() {
  const os = window.oneScreen;
  if (!os) return [];
  const off = (a) => { const st = a.style; if (st && (st.display === 'none' || st.visibility === 'hidden' || (st.opacity !== '' && Number(st.opacity) < 0.02))) return true; if (!a.getAttribute) return false; const o = a.getAttribute('opacity'); return a.getAttribute('display') === 'none' || a.getAttribute('visibility') === 'hidden' || (o !== null && Number(o) < 0.02); };
  const hidden = (e, root) => { for (let a = e; a && a !== root; a = a.parentNode) { if ((a.classList && a.classList.contains('hide')) || off(a)) return true; } return false; };
  const name = (e) => '「' + e.textContent.trim().slice(0, 22) + '」';
  const same = (r, q) => q && Math.abs(r.left - q.left) < 0.5 && Math.abs(r.top - q.top) < 0.5 && Math.abs(r.width - q.width) < 0.5;
  // 下の文字 L が、上に描いた文字でない物（不透明な板）に全部隠されているか（枠の中の 5 点で一番上の要素を見る）。
  // 上の物が文字なら隠れているとはみなさない（文字に文字が重なって読めないのは誤り）
  const covered = (L) => { const r = L.getBoundingClientRect(); return [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7]].every(([fx, fy]) => { const el = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return el && el !== L && !L.contains(el) && !el.closest('text'); }); };
  const out = [], seen = new Set();
  const DT = 0.05, K = 300, EVERY = 5;
  for (const play of [true, false]) {
    os.motion.playing = play; os.motion.speed = play ? 0 : 1;
    for (let i = 0; i < os.count && out.length < 80; i++) {
      const ctx = os.ctx(i);
      if (!ctx || !ctx.svg) continue;
      os.show(i);
      await new Promise((r) => setTimeout(r, 30));
      const N = ctx.steps ? ctx.steps.length : 1;
      for (let s = 0; s < N; s++) {
        try {   // 1 つの段階の例外で、残りの段階を調べるのをやめない
          if (ctx.steps) ctx.goStep(s);
          const t0 = ctx.t, KK = ctx.def && ctx.def.frame ? K : 0;
          const first = new Map(), moved = new Set(), prev = new Map(), found = [];
          const firstR = new Map(), movedR = new Set(), prevR = new Map();
          let err = null;
          for (let k = 0; k <= KK; k++) {
            if (k > 0) {
              try { ctx.ts = k * DT; ctx.t = t0 + k * DT; ctx.def.frame(ctx, ctx.t, DT); }
              catch (e) { err = { k, msg: (e && e.message) || String(e) }; break; }   // そこまでに見つけた重なりは出す
            }
            if (k % EVERY) continue;
            let fr = ctx.svg.getBoundingClientRect();
            const vb = ctx.svg.viewBox && ctx.svg.viewBox.baseVal, m = ctx.svg.getScreenCTM();
            if (vb && vb.width && m) { const p0 = new DOMPoint(vb.x, vb.y).matrixTransform(m), p1 = new DOMPoint(vb.x + vb.width, vb.y + vb.height).matrixTransform(m); fr = { left: Math.min(p0.x, p1.x), top: Math.min(p0.y, p1.y), right: Math.max(p0.x, p1.x), bottom: Math.max(p0.y, p1.y) }; }
            const bx = [...ctx.svg.querySelectorAll('text')].filter((e) => e.textContent.trim() && !hidden(e, ctx.svg)).map((e) => ({ e, r: e.getBoundingClientRect() })).filter((b) => b.r.width > 0.5 && b.r.height > 0.5);
            bx.forEach((b) => { const f = first.get(b.e); if (!f) first.set(b.e, b.r); else if (!same(b.r, f)) moved.add(b.e); });
            const still = (b) => k === 0 || same(b.r, prev.get(b.e));
            for (let a = 0; a < bx.length; a++) {
              const A = bx[a].r;
              const ox = Math.max(fr.left - A.left, A.right - fr.right), oy = Math.max(fr.top - A.top, A.bottom - fr.bottom);
              if ((ox > 2 || oy > 2) && still(bx[a])) found.push({ k, out: Math.round(Math.max(ox, oy)), a: bx[a].e });
              for (let b = a + 1; b < bx.length; b++) {
                const B = bx[b].r;
                const w = Math.min(A.right, B.right) - Math.max(A.left, B.left), h = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
                if (w <= 1 || h <= 1 || w * h < 0.15 * Math.min(A.width * A.height, B.width * B.height)) continue;
                if (!still(bx[a]) || !still(bx[b])) continue;
                if (same(A, B) && bx[a].e.textContent === bx[b].e.textContent) continue;   // 同じ文字を同じ位置に重ねた色替え（図の作り）
                const lowA = !!(bx[a].e.compareDocumentPosition(bx[b].e) & Node.DOCUMENT_POSITION_FOLLOWING);   // 文書の順で後の要素が上に描かれる
                found.push({ k, a: bx[a].e, b: bx[b].e, cov: covered(lowA ? bx[a].e : bx[b].e) });
              }
            }
            const rs = [...ctx.svg.querySelectorAll('rect')].filter((e) => / f-(?!none)/.test(' ' + (e.getAttribute('class') || '')) && !hidden(e, ctx.svg)).map((e) => ({ e, r: e.getBoundingClientRect() })).filter((b) => b.r.width > 2 && b.r.height > 2);
            rs.forEach((b) => { const f = firstR.get(b.e); if (!f) firstR.set(b.e, b.r); else if (!same(b.r, f)) movedR.add(b.e); });
            for (const R of rs) {
              if (!(k === 0 || same(R.r, prevR.get(R.e)))) continue;
              for (const T of bx) {
                if (!still(T) || R.e.parentNode.contains(T.e)) continue;
                const A = T.r, B = R.r;
                const w = Math.min(A.right, B.right) - Math.max(A.left, B.left), h = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
                if (w <= 1 || h <= 1 || w * h < 0.25 * A.width * A.height) continue;
                if (!(T.e.compareDocumentPosition(R.e) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;   // 四角が文字より下なら隠さない
                found.push({ k, a: T.e, rect: R.e });
              }
            }
            rs.forEach((b) => prevR.set(b.e, b.r));
            bx.forEach((b) => prev.set(b.e, b.r));
          }
          const where = (k) => ctx.id + (ctx.steps ? ' 段階' + (s + 1) : '') + (play ? ' ' + (k * DT).toFixed(2) + '秒' : '（止めたとき）');
          for (const f of found) {
            const key = ctx.id + s + '|' + f.a.textContent + '|' + (f.b ? f.b.textContent : f.rect ? 'rect' : 'out');
            if (seen.has(key)) continue;
            if (f.out) { seen.add(key); out.push(where(f.k) + ': ' + name(f.a) + 'が図の外へ ' + f.out + 'px'); continue; }
            if (f.rect) {
              if (!movedR.has(f.rect)) continue;   // 動かない板が覆うのは図の作り
              seen.add(key);
              out.push(where(f.k) + ': ' + name(f.a) + 'が動く札の四角に隠れる' + (f.k === 0 ? '（最初の位置）' : '（止まる位置）'));
              continue;
            }
            const mv = moved.has(f.a) || moved.has(f.b);
            if (!mv && f.cov) continue;   // 動かない板が下の文字を覆っている（図の作り）
            seen.add(key);
            out.push(where(f.k) + ': ' + name(f.a) + 'と' + name(f.b) + (mv ? (f.k === 0 ? '（動く札の最初の位置）' : '（動く札の止まる位置）') : '（動かない文字どうし）'));
          }
          if (err && !seen.has(ctx.id + s + '|err')) { seen.add(ctx.id + s + '|err'); out.push(where(err.k) + ': frame の例外で、ここから先は調べていない（' + err.msg + '）'); }
        } catch (e) { out.push(ctx.id + (ctx.steps ? ' 段階' + (s + 1) : '') + ': 調べる途中で例外 ' + ((e && e.message) || e)); }
      }
      if (ctx.steps) ctx.goStep(0);
    }
  }
  os.motion.playing = false; os.motion.speed = 1;
  return out;
}

/* SVG の要素に付いた f-/s-/t-/w… のクラスのうち、どの CSS の規則にも無いもの（時刻送りの後に呼ぶ。段階の途中で作られる要素も数える） */
function classes() {
  const known = new Set();
  const walk = (rs) => { for (const r of rs) { if (r.selectorText) (r.selectorText.match(/\.[A-Za-z][\w-]*/g) || []).forEach((c) => known.add(c.slice(1))); if (r.cssRules) walk(r.cssRules); } };
  for (const sh of document.styleSheets) { let rs; try { rs = sh.cssRules; } catch (e) { continue; } walk(rs); }   // 別のオリジンの CSS（フォント）は読めない
  const vocab = /^(f|s|t)-[\w-]+$|^w\d+$|^dash\d?$|^round$|^glow$/;
  const miss = {};
  document.querySelectorAll('svg *').forEach((e) => { const c = e.getAttribute('class'); if (!c) return; c.split(/\s+/).forEach((t) => { if (t && vocab.test(t) && !known.has(t)) miss[t] = (miss[t] || 0) + 1; }); });
  return miss;
}

/* 本文の字数の目安を超える所（1画面に収めるための予算）。段階の本文 160 字・リード 110 字・補足 1 段落 140 字・図の説明 120 字 */
function lens() {
  const os = window.oneScreen;
  const plain = (s) => String(s || '').replace(/\{[ehprdx]\|([^}]*)\}/g, '$1').replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, '$1').replace(/\*\*|`/g, '');
  const len = (s) => Array.from(plain(s).replace(/\s+/g, ' ').trim()).length;
  const out = [];
  document.querySelectorAll('section.scene').forEach((sec, i) => {
    const ctx = os && os.ctx(i);
    if (ctx && ctx.steps) ctx.steps.forEach((st, k) => { const n = len(st.text); if (n > 160) out.push(sec.id + ' 段階' + (k + 1) + ' の本文 ' + n + ' 字（目安 160）'); });
    sec.querySelectorAll('.a-lead').forEach((p) => { const n = len(p.textContent); if (n > 110) out.push(sec.id + ' のリード ' + n + ' 字（目安 110）'); });
    sec.querySelectorAll('.a-after p').forEach((p) => { const n = len(p.textContent); if (n > 140) out.push(sec.id + ' の補足 ' + n + ' 字（目安 140）'); });
    sec.querySelectorAll('figcaption').forEach((p) => { const n = len(p.textContent); if (n > 120) out.push(sec.id + ' の図の説明 ' + n + ' 字（目安 120）'); });
  });
  return out;
}

/* 縦読み版: 横スクロールと、場面から横にはみ出す要素（横にスクロールする図の箱と表の箱の中は除く） */
function measurePhone() {
  const de = document.documentElement;
  const skip = (el) => el.closest('thead, .mbar, .fig-scroll, .tbl-wrap > *, .topbar');
  const scenes = [...document.querySelectorAll('section.scene')];
  const out = [];
  for (const s of (scenes.length ? scenes : [document.body])) {
    const r = s.getBoundingClientRect();
    for (const el of s.querySelectorAll('*')) {
      if (skip(el)) continue;
      const b = el.getBoundingClientRect();
      if (b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5)) {
        const cls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
        out.push((s.id || 'body') + ' ' + el.tagName.toLowerCase() + (cls ? '.' + cls.trim().split(/\s+/).slice(0, 3).join('.') : '') + ' ' + Math.round(b.left) + '..' + Math.round(b.right));
        if (out.length >= 12) return { fit: de.classList.contains('fit'), hscroll: de.scrollWidth - de.clientWidth, over: out };
      }
    }
  }
  return { fit: de.classList.contains('fit'), hscroll: de.scrollWidth - de.clientWidth, over: out };
}

/* 場面 scene の段階 step（1 始まり）を開き、ts を at 秒まで 0.05 秒刻みに進めて frame を呼ぶ（写真の前に使う）。
   paused なら時刻を進めない。止めた人・動きを減らす設定の人は、どの段階も ts = 0 で frame(dt = 0) を描いた姿だけを見る */
async function advance(scene, step, at, paused) {
  const os = window.oneScreen;
  if (!os) return 'oneScreen が無い（1画面版になっていない）';
  const play = document.querySelector('#mo-play');
  if (paused && os.motion.playing && play) play.click();   // 上部バーの表示も「動かす」にそろえる
  os.motion.playing = !paused; os.motion.speed = paused ? 1 : 0;
  if (paused) at = 0;
  if (scene >= os.count) return '場面 ' + scene + ' は無い（' + os.count + ' 場面）';
  os.show(scene);
  await new Promise((r) => setTimeout(r, 50));
  const ctx = os.ctx(scene);
  if (ctx && ctx.steps) {
    if (step > ctx.steps.length) return '段階 ' + step + ' は無い（' + ctx.steps.length + ' 段階）';
    ctx.goStep(0); ctx.goStep(step - 1);
  }
  if (!ctx || !ctx.def || !ctx.def.frame) return 'ok';
  const DT = 0.05, K = Math.round(at / DT), t0 = ctx.t;
  try {
    for (let k = 1; k <= K; k++) { ctx.ts = k * DT; ctx.t = t0 + k * DT; ctx.def.frame(ctx, ctx.t, DT); }
    ctx.def.frame(ctx, ctx.t, 0);
  } catch (e) { return '例外: ' + ((e && e.message) || e); }
  return 'ok';
}

const call = (fn, ...a) => '(' + fn.toString() + ')(' + a.map((x) => JSON.stringify(x)).join(',') + ')';

/* ---------- 1 ページを測る ---------- */
async function checkPage(cdp, sid, base, page) {
  const url = base + page.split(path.sep).join('/');
  const stem = path.basename(page, '.html');
  // 読み込みの問題。同じサイトの資源は失敗、別のオリジン（Web フォントなど）は注意にする。
  // ネットワークの無い環境（サンドボックス）でも、フォントが落ちて既定の書体になるだけで、ページは動くため
  const netErrors = [], extErrors = [], reqUrl = new Map();
  const put = (u, what) => (u.startsWith(base) ? netErrors : extErrors).push(what + ' ' + u.replace(base, ''));
  const onEvent = (msg) => {
    if (msg.sessionId !== sid) return;
    if (msg.method === 'Network.requestWillBeSent') reqUrl.set(msg.params.requestId, msg.params.request.url);
    if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400 && !/favicon/.test(msg.params.response.url)) put(msg.params.response.url, String(msg.params.response.status));
    if (msg.method === 'Network.loadingFailed' && !msg.params.canceled) put(reqUrl.get(msg.params.requestId) || '', '失敗 ' + (msg.params.errorText || '') + ' ' + (msg.params.type || ''));
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      const text = (d.exception && d.exception.description) || d.text || '';
      netErrors.push('例外(読み込み時) ' + text.split('\n')[0].slice(0, 200) + (d.url ? ' @' + d.url.split('/').pop() + ':' + d.lineNumber : ''));
    }
  };
  cdp.on(onEvent);
  const ev = (expr) => cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid).then((r) => {
    if (r.exceptionDetails) throw new Error('計測スクリプトのエラー: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  });
  const load = async (w, h, mobile) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile: !!mobile }, sid);
    const loaded = new Promise((resolve) => {
      const on = (msg) => { if (msg.sessionId === sid && msg.method === 'Page.loadEventFired') { cdp.off(on); resolve(); } };
      cdp.on(on);
      setTimeout(() => { cdp.off(on); resolve(); }, 8000);
    });
    await cdp.send('Page.navigate', { url }, sid);
    await loaded;
    await ev('document.fonts.ready.then(() => true)').catch(() => {});
    await sleep(350);
  };
  const shot = async (file, clip) => {
    fs.mkdirSync(opt.shots, { recursive: true });
    const r = await cdp.send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' }, sid);
    fs.writeFileSync(path.join(opt.shots, file), Buffer.from(r.data, 'base64'));
  };
  const errsInto = async (tag) => (await ev('window.__errs || []')).forEach((e) => allErrs.push(tag + ' ' + e.pos + ': [' + e.kind + '] ' + e.msg));
  const dk = opt.dark ? '-dark' : '';
  const lines = [], allErrs = [];
  let bad = false;

  // 1画面版
  for (const [w, h] of DESKTOP) {
    await load(w, h, false);
    const r = await ev(call(measureDesktop));
    await errsInto(w + 'x' + h);
    if (r.plain) {
      const over = r.over > 0 || r.overX > 0;
      if (over) bad = true;
      lines.push(`  ${w}x${h}  場面の無いページ: ` + (over ? `はみ出し 縦${r.over}px 横${r.overX}px` : 'はみ出しなし'));
      continue;
    }
    if (!r.fit) { bad = true; lines.push(`  ${w}x${h}  1画面版になっていない（html に .fit が付いていない。engine.js を head で defer なしに読んでいるか）`); continue; }
    const overs = r.scenes.filter((x) => x.over > 0 || x.overX > 0);
    if (overs.length) bad = true;
    const tight = r.scenes.reduce((a, x) => (x.slack < a.slack ? x : a), r.scenes[0]);
    lines.push(`  ${w}x${h}  拡大率 ${Number(r.s).toFixed(3)}  舞台 ${Math.round(parseFloat(r.W))}x${Math.round(parseFloat(r.H))}  ` +
      (overs.length ? 'はみ出し: ' + overs.map((x) => `${x.id} 縦${x.over}px${x.overX > 0 ? ' 横' + x.overX + 'px' : ''}${x.at ? '（' + x.at + '）' : ''}`).join('、') : 'はみ出しなし') +
      `  ／ 最も余裕のない場面: ${tight.id}（余り ${tight.slack}px${tight.at ? '、' + tight.at : ''}）`);
    if (r.bar.probs.length) { bad = true; lines.push(`  ${w}x${h}  上部バーのはみ出し: ` + r.bar.probs.join('、')); }
    if (r.bar.folded.length) lines.push(`  ${w}x${h}  注記: 上部バーの凡例を隠した（幅が足りない。${r.bar.folded.length === r.scenes.length ? '全場面' : r.bar.folded.join('・')}）`);
    if (w === DESKTOP[0][0]) lines.push('  場面: ' + r.scenes.map((x) => `${x.id}${x.tab ? '「' + x.tab + '」' : ''}${x.steps ? ' 段階' + x.steps : ''}`).join('  '));
  }

  // リンク: 同じサイトのファイルが在るか、#id（#s3.2 は場面の id）の行き先が在るか
  const hrefs = await ev('[...new Set([...document.querySelectorAll("a[href]")].map((a) => new URL(a.getAttribute("href"), document.baseURI).href))]');
  const broken = [];
  for (const h of hrefs) {
    if (!h.startsWith(base)) continue;
    const u = new URL(h);
    let file = path.join(ROOT, decodeURIComponent(u.pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    const rel = path.relative(ROOT, file);
    if (!fs.existsSync(file)) { broken.push(rel + u.hash); continue; }
    if (u.hash.length > 1 && u.hash !== '#last') {
      const id = decodeURIComponent(u.hash.slice(1)).replace(/^(s\d+)\.\d+$/, '$1');
      const self = file === path.join(ROOT, page);
      const found = self ? await ev('!!document.getElementById(' + JSON.stringify(id) + ')') : fs.readFileSync(file, 'utf8').includes('id="' + id + '"');
      if (!found) broken.push(rel + u.hash + '（行き先の id が無い）');
    }
  }
  if (broken.length) { bad = true; lines.push('  リンク切れ ' + broken.length + '件: ' + broken.join(' ／ ')); }
  else lines.push('  リンク切れ: なし');

  // 時刻送り・未定義のクラス・字数
  const sw = await ev(call(sweep));
  sw.forEach((e) => allErrs.push('時刻送り ' + e));
  lines.push('  時刻送り（各段階 20 秒）: ' + (sw.length ? '例外 ' + sw.length + '件' : '例外なし'));
  const miss = Object.entries(await ev(call(classes)));
  if (miss.length) bad = true;
  lines.push('  未定義のクラス: ' + (miss.length ? miss.map(([k, n]) => k + '（' + n + '）').join(' ') + ' — base.css にもページの style にも無い' : 'なし'));
  const ln = await ev(call(lens));
  lines.push('  字数の目安: ' + (ln.length ? '注意 ' + ln.length + '件' : '超える所なし'));
  ln.slice(0, 12).forEach((e) => lines.push('    - ' + e));
  await errsInto('時刻送り');

  if (opt.nav) {
    await load(DESKTOP[0][0], DESKTOP[0][1], false);   // 基準（初めて順に進めたときの見た目）を取るため、読み込み直す
    const nv = await ev(call(nav));
    lines.push('  段階の行き来: ' + (nv.length ? '注意 ' + nv.length + '件（順に進めたときと見た目が違う。onStep が差分で書かれていないか）' : '違いなし'));
    nv.slice(0, 12).forEach((e) => lines.push('    - ' + e));
    await errsInto('行き来');
  }
  if (opt.overlap) {
    await load(DESKTOP[0][0], DESKTOP[0][1], false);
    const ov = await ev(call(overlap));
    lines.push('  文字の重なり（各段階 15 秒）: ' + (ov.length ? '注意 ' + ov.length + '件（--at で撮って確かめる）' : 'なし'));
    ov.slice(0, 40).forEach((e) => lines.push('    - ' + e));
    await errsInto('重なり');
  }

  // 写真（1920x880 の各場面。--all-steps なら全段階）
  if (opt.shots) {
    await load(DESKTOP[0][0], DESKTOP[0][1], false);
    const count = await ev('document.querySelectorAll("section.scene").length');
    for (let i = 0; i < Math.max(1, count); i++) {
      if (count) { await ev(`(() => { const t = document.querySelector('.tabs [data-go="${i}"]'); if (t) t.click(); else if (window.oneScreen) window.oneScreen.show(${i}); return 1; })()`); await sleep(700); }
      await shot(`${stem}-desktop${dk}-s${i}.png`);
      if (opt.allSteps) {
        for (let k = 2; k <= 40; k++) {
          const more = await ev(`(() => { const s = document.querySelectorAll('section.scene')[${i}]; const b = s && s.querySelector('[data-measure="next"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
          if (!more) break;
          await sleep(700);
          await shot(`${stem}-desktop${dk}-s${i}-step${k}.png`);
        }
      }
    }
  }
  // 時刻を指定した写真（--at）
  for (const a of opt.at) {
    await load(DESKTOP[0][0], DESKTOP[0][1], false);
    for (const t of opt.paused ? [0] : a.times) {   // 止めたときの姿は時刻によらず 1 枚
      const r = await ev(call(advance, a.scene, a.step, t, opt.paused));
      if (r !== 'ok') { bad = true; lines.push(`  写真 s${a.scene} 段階${a.step} ${t} 秒: ${r}`); continue; }
      await sleep(450);   // .fade（0.35 秒）の遷移が終わるまで待つ
      const file = `${stem}-s${a.scene}-step${a.step}${opt.paused ? '-paused' : '-t' + t}${dk}.png`;
      await shot(file);
      lines.push('  写真: ' + path.join(opt.shots, file));
    }
  }

  // 縦読み版
  if (opt.phone) {
    await load(PHONE[0], PHONE[1], true);
    // 縦読み版は画面に入った場面から図を組み立てるので、全場面を一度通す
    await ev(`(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); for (const s of document.querySelectorAll('section.scene')) { s.scrollIntoView({ block: 'start' }); await w(120); } window.scrollTo(0, 0); await w(200); return 1; })()`);
    const ph = await ev(call(measurePhone));
    await errsInto('phone');
    if (ph.fit || ph.hscroll > 0 || ph.over.length) bad = true;
    lines.push(`  ${PHONE[0]}x${PHONE[1]}  ${ph.fit ? '1画面版のまま（縦読み版に切り替わっていない）' : '縦読み版'}  横スクロール ${ph.hscroll > 0 ? ph.hscroll + 'px 出る' : 'なし'}  場面からはみ出す要素 ${ph.over.length ? ph.over.length + '個: ' + ph.over.join(' ／ ') : 'なし'}`);
    if (opt.shots) {
      // 場面ごとに 1 枚。画面の外まで 1 枚で撮ると図が抜けることがあるので、画面の高さを場面に合わせ、先頭まで送ってから撮る。
      // 下端に貼り付く操作の帯（.mbar）は、撮る間だけ元の位置に置く
      await ev(`(() => { const st = document.createElement('style'); st.textContent = '.mbar { position: static !important; }'; document.head.appendChild(st); return 1; })()`);
      const rects = await ev(`[...document.querySelectorAll('section.scene')].map((s) => { const r = s.getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.ceil(r.height)]; })`);
      for (let i = 0; i < rects.length; i++) {
        const [y, h] = rects[i], hh = Math.min(h, 6000);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: PHONE[0], height: Math.max(PHONE[1], hh), deviceScaleFactor: 2, mobile: true }, sid);
        await ev(`(async () => { window.scrollTo(0, ${y}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await new Promise((r) => setTimeout(r, 300)); return 1; })()`);
        await shot(`${stem}-phone${dk}-s${i}.png`, { x: 0, y, width: PHONE[0], height: hh, scale: 1 });
      }
    }
  }
  cdp.off(onEvent);

  const uniq = [...new Set(allErrs.map((e) => e.replace(/^\S+ /, '')))];
  if (netErrors.length) { bad = true; lines.push('  読み込みの問題: ' + [...new Set(netErrors)].join(' ／ ')); }
  if (extErrors.length) lines.push('  注意: 別のオリジンの資源を読めない（Web フォントなら既定の書体で測った）: ' + [...new Set(extErrors)].slice(0, 6).join(' ／ '));
  if (uniq.length) { bad = true; lines.push('  JS のエラー ' + uniq.length + '件:'); uniq.slice(0, 12).forEach((e) => lines.push('    - ' + e)); }
  else if (!netErrors.length) lines.push('  JS のエラー: なし');
  if (opt.shots && !opt.at.length) lines.push('  写真: ' + opt.shots);
  console.log((bad ? '✗ ' : '✓ ') + page + '\n' + lines.join('\n'));
  return !bad;
}

/* ---------- main ---------- */
const server = await serve();
const base = `http://127.0.0.1:${server.port}/`;
let chrome, ok = true;
try {
  chrome = await launchChrome();
  const cdp = new CDP(chrome.ws);
  await cdp.connect();
  for (const p of opt.pages) {
    const rel = path.relative(ROOT, path.resolve(p));
    if (rel.startsWith('..') || !fs.existsSync(path.join(ROOT, rel))) { console.log('✗ ' + p + '  --root（' + ROOT + '）の中に無い'); ok = false; continue; }
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sid);
    await cdp.send('Runtime.enable', {}, sid);
    await cdp.send('Network.enable', {}, sid);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + hook.toString() + ')()' }, sid);
    if (opt.dark) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, sid);
    try {
      if (!await checkPage(cdp, sid, base, rel)) ok = false;
    } catch (e) {
      ok = false;
      console.log('✗ ' + rel + '  計測が失敗: ' + e.message);
    }
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
  cdp.close();
} finally {
  if (chrome) await chrome.kill();
  server.close();
}
process.exit(ok ? 0 : 1);
