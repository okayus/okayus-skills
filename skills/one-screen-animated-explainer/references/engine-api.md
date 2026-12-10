# エンジンの API とページの骨組み

`assets/engine.js`（`window.Stage`）と `assets/base.css` の参照。動く見本は `assets/template.html`。

## 目次

1. ページの骨組み
2. 場面の型
3. `Stage.page` の定義
4. `ctx`
5. 部品（`Stage.util` / `Stage.svg` / `Stage.anim` / `Stage.zoom`）
6. クラスと data 属性
7. 検証とページの外から使う入口

## 1. ページの骨組み

```html
<!doctype html>
<html lang="ja" data-store="mysite">   <!-- data-store は localStorage の名前の頭（同じオリジンのサイトを分ける。既定 stage） -->
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>題</title>
<link rel="stylesheet" href="../assets/base.css">
<script src="../assets/engine.js"></script>   <!-- head の中、defer なし（1画面版の判定を本文より前に走らせる） -->
<style>/* このページだけのスタイル */</style>
</head>
<body>
<div class="app">
<main class="scenes">
  <section class="scene sc-cover on" id="s0" data-tab="表紙">…</section>
  <section class="scene sc-anim" id="s1" data-tab="短い名">…</section>
  …
  <section class="scene sc-wrap" id="s7" data-tab="まとめ">…</section>
</main>
</div>
<script>
(() => {
  const U = Stage.util, S = Stage.svg, A = Stage.anim, Z = Stage.zoom;
  const s1 = { steps: [ … ], setup(ctx) { … }, onStep(ctx, i) { … }, frame(ctx, t, dt) { … } };
  Stage.page({ meta: { title: '題', legend: [ … ] }, scenes: { s1 } });
})();
</script>
</body>
</html>
```

- 場面は `section.scene` で、id は `s0` から順に付ける。`data-tab` が上部バーのタブ名（2〜8 文字）になる。最初の場面に `on` を付ける。
- 上部バー（題・タブ・凡例・動きの操作・‹ ›）はエンジンが `meta` と `data-tab` から組み立てる。HTML には書かない。
- 段階（`steps`）も動き（`frame`）も持つ場面が無いページでは、動きの操作を出さず、「自動で進む」も切る。
- ページのスクリプトの文字列やコメントに `</script>` を書かない（`<\/script>` と書く）。HTML のパーサがそこで script を閉じる。

## 2. 場面の型

| 型 | 使う所 | 1画面版の配置 | 置くもの |
|---|---|---|---|
| `sc-cover` | 表紙（`s0`） | 左に題・リード・凡例・操作の説明、右に構成（目次）、下に移動と注記 | `.a-main`（`p.eyebrow[data-auto]`、`h1`、`p.standfirst`、`p.legend[data-auto]`、`p.keys.fit-only[data-auto]`）、`nav.toc.a-toc`、`footer.cover-foot.a-foot`（`nav.chnav[data-auto]` と注記） |
| `sc-anim` | 動く場面 | 左 37% に説明の列、右 63% に図（`.wide-text` で 42% : 58%） | `header.sh.a-sh`、`.col.a-left`（`p.prose.a-lead` → `.narr-slot.a-panel` → `.prose.a-after`）、`figure.anim-fig.a-fig`（`.fig-scroll > svg[viewBox="0 0 960 560"]` と `figcaption`） |
| `sc-wrap` | まとめ（最後） | 左に要点、右に用語表、下に移動 | `.prose.a-text > ol.keypoints`、`.tbl-wrap.a-tbl > table.gloss`、`.a-after > nav.chnav[data-auto]` |

動く場面の HTML:

```html
<section class="scene sc-anim" id="s1" data-tab="原子" aria-labelledby="h-s1">
  <header class="sh a-sh">
    <h2 id="h-s1"><span class="n">1</span>原子と自由電子</h2>
    <p class="sh-meta"><span class="chip">銅 Cu</span><span class="chip">模式図</span></p>
  </header>
  <div class="col a-left">
    <p class="prose a-lead">リード（70〜110 字）。</p>
    <div class="narr-slot a-panel"></div>   <!-- エンジンが段階の説明欄（題・本文・操作）に置き換える -->
    <div class="prose a-after"><p class="note">補足（1 段落 90〜140 字）。</p></div>
  </div>
  <figure class="anim-fig a-fig">
    <div class="fig-scroll"><svg viewBox="0 0 960 560" role="img" aria-label="図の中身を 1 文で"></svg></div>
    <figcaption>図1　図の説明（1〜2 文）。</figcaption>
  </figure>
</section>
```

新しい型を足すときは、`base.css` の型と同じく、縦読み版の `grid-template-areas`（`.sc-xxx`）と 1画面版の列・行・areas（`.fit .sc-xxx`）の 2 つを書く。縦読み版の並びは読む順（見出し → リード → 図 → 説明欄 → 補足 → 下端の操作）にする。

## 3. `Stage.page` の定義

```js
Stage.page({
  meta: {
    title: '電子と電流',                 // 上部バーの題
    eyebrow: '第I部 ／ 第1章',            // 上部バーと表紙（.eyebrow[data-auto]）の小さい字（省略可）
    legend: [{ c: 'e', label: '電子・電流' }, { c: 'x', label: '注目' }],   // 色の凡例 2〜5 個。c は e h p r d x
    home: '../index.html', homeTitle: '目次',   // 上部バーの題のリンク先。前のページが無いときの ‹ の行き先（省略可）
    prev: { href: '00-intro.html', title: '前のページの題', kind: '前の章' },   // ‹ で #last（最後の場面）へ（省略可）
    next: { href: '02-diode.html', title: '次のページの題', lead: '次の表紙のリードの 1 文目', kind: '次の章' },   // › で #s1 へ。href に # を書けばそのまま
    keys: '…',        // 表紙の操作の説明（HTML）を差し替える（省略可）
    resume: false     // 「続きから」を残さないページ（目次など）
  },
  stepDur: 10,        // 「自動で進む」の 1 段階の秒数（省略すると本文の字数から 8 ＋ 0.1 × 字数、12〜30 秒）
  stillDur: 15,       // 「自動で進む」で段階の無い場面に留まる秒数（場面ごとには def.dur）
  scenes: {
    s1: {
      steps: [
        { title: '見出し', text: '本文（簡易マークアップ可、160 字まで）', where: '小さな前置き（省略可）', dur: 12, enter(ctx, prevIdx) {} },
      ],
      setup(ctx) {},              // 場面を初めて出したときに 1 回。部品を全部作る
      onStep(ctx, i, prevIdx) {}, // 段階が変わった直後。setup の直後にも今の段階 i と prevIdx = -1 で呼ばれる（#s3.2 で開いたときや ‹ で入ったときは i > 0）。段階の見た目を全部決める
      frame(ctx, t, dt) {},       // 表示中、毎フレーム。t は場面を開いてからの秒、dt は前のフレームからの秒（止めると 0）
      resize(ctx) {},             // 幅が変わったとき（省略可）
      enterScene(ctx) {},         // 場面に入るたび（省略可）
      leave(ctx) {}               // 別の場面に移るとき（省略可）
    }
  }
});
```

- 呼ぶ順: 場面を初めて出す → `setup` → `onStep(今の段階, prevIdx = -1)` → `frame(dt = 0)`。今の段階は 0 とは限らない（`#s3.2` で開いた、‹ で前の場面の最後の段階から入った、`data-step` のリンクで来た）。段階が変わる → `steps[i].enter` → `onStep` → `frame(dt = 0)`。表示中 → `frame(dt > 0)` が毎フレーム（止めている間は呼ばれない）。
- 縦読み版では、画面に入った場面から `setup` が走り、画面に最も大きく映る場面だけに `frame` が呼ばれる。
- 場面の関数で例外が出ると、エンジンがその場面に赤い注記を出し、`console.error('[Stage] scene sN でエラー:', …)` に残す（検証が拾う）。場面ごとに 1 回だけ。
- `dt` は 0.1 秒で頭打ちにし（タブを戻したときに飛ばない）、速さ（0.5×・1×・2×）を掛けてある。

段階の本文の簡易マークアップ:

| 書き方 | 出るもの |
|---|---|
| `[[3\|電流と抵抗]]` | 場面3 へのリンク（「3「電流と抵抗」」） |
| `[[3:2\|電流と抵抗]]` | 場面3 の 3 段階め（0 始まり）へのリンク |
| `[[02-diode.html#s4.2\|第2章 場面4]]` | 別のページの場面4 段階2 へのリンク（文字はそのまま） |
| `` `code` ``・`**太字**` | 等幅・太字 |
| `{e\|電子}` | 色付きの語（`e h p r d x`。意味は凡例と同じ） |

`[[3:2|…]]` と `data-step` の段階は 0 始まり、URL の `#sN.K` と `verify.mjs --at N.K` の段階は 1 始まりである（同じ段階は `#s3.3`）。

HTML に直接書く本文（リード・補足・まとめ）では、`<a class="xref" href="#s3" data-go="3">3「電流と抵抗」</a>`、`<span class="tag e">電子</span>` と書く。

## 4. `ctx`

| フィールド | 中身 |
|---|---|
| `id`・`index`・`root` | 場面の id（`s1`）、番号、`section` 要素 |
| `svg` | 場面の図（`svg[data-anim]`、無ければ `.anim-fig svg`） |
| `steps`・`step` | 段階の配列（無ければ null）、いまの段階（0 始まり） |
| `t`・`ts` | 場面を開いてからの秒、いまの段階に入ってからの秒（段階が変わると 0） |
| `state` | 自由に使う入れ物（部品の参照を入れる） |
| `def` | 場面の定義 |
| `$(sel)`・`$$(sel)` | 場面の中の要素 |
| `goStep(n)`・`next()`・`prev()` | 段階を移す |
| `settle()` | 止めているときも 1 回 `frame(dt = 0)` で描き直す |

## 5. 部品

### `Stage.util`（`U`）

| 関数 | 中身 |
|---|---|
| `clamp(v, a, b)`・`lerp(a, b, t)`・`mod(v, m)` | 切り詰め・線形補間・負にならない剰余 |
| `prog(t, t0, dur)` | t0 から dur 秒で 0→1（前は 0、後は 1 のまま） |
| `remap(v, a, b, c, d)` | [a,b] を [c,d] へ比例で写す（切り詰める） |
| `ease.inOut / out / in / back` | 0..1 の緩急 |
| `pulse(t, period)`・`cycle(t, period)` | 0→1→0 のなめらかな繰り返し・0→1 の鋸波 |
| `seq(t, durs, loop)` | 時刻を区間の列に当てはめる → `{ i, f, t, done }`（今の区間、区間の中の進み 0..1、区間の中の秒、全部終わった） |
| `seg(f, n)` | 0..1 を n 区間に分けたときの区間番号 |
| `fmt(n, 桁)`・`esc(s)`・`rich(s)` | 桁区切り・HTML の逃がし・簡易マークアップを HTML に |

### `Stage.svg`（`S`）

属性は `{ cls: 'f-e w2' }` のように書く（`cls` が class、`text` が中身、`style` はオブジェクトでも書ける）。親はふつう最後の引数で、`label` と `arrow` は最初、`lines` は 5 番目（6 番目が行の高さ）。

| 関数 | 中身 |
|---|---|
| `el(tag, attrs, parent)`・`g(attrs, parent)` | 要素・グループ |
| `rect(x, y, w, h, a, p)`・`circle(cx, cy, r, a, p)`・`line(x1, y1, x2, y2, a, p)`・`path(d, a, p)`・`poly(pts, a, p)`・`polygon(pts, a, p)` | 図形（`pts` は `[[x, y], …]`） |
| `text(x, y, s, a, p)`・`lines(x, y, [行…], a, p, 行の高さ)` | 文字・複数行の文字 |
| `label(parent, x, y, 文字, { cls, box, w, h, pad, rx })` | 枠付きの札（中心座標）。幅は getBBox で測る。`display: none` の中では測れないので `w` を渡す |
| `arrow(parent, x1, y1, x2, y2, 色, attrs)`・`markers(svg)(色)` | 矢印・矢じり（色は `fg mid dim e h p r d x`） |
| `len(path)`・`along(path, f)`・`place(node, path, f, rotate)` | 道の長さ、道の上の f（0..1）の点、部品を道の上へ移す（rotate で進行方向に向ける） |
| `show(node, on)`・`fade(node, on)` | display で出し入れ・`.fade` と `.hide` で 0.35 秒かけて出し入れ |
| `clear(node)` | 子を全部消す |

### `Stage.anim`（`A`）

| 関数 | 中身 |
|---|---|
| `flow(path, { count, speed, r, cls, parent, reverse, jitter, fade, phase })` | 道に沿って粒を流す。毎フレーム `update(dt)`。`set('speed', v)`・`set('reverse', true)`・`show(on)`・`reset()` |
| `wave(path, { x0, x1, y, amp, lambda, speed, env, samples })` | 正弦波を path に描く。毎フレーム `update(dt)`。`env(f)` で位置ごとに振幅を掛ける。`set(k, v)` で値を変え、`draw()` で描き直す |

### `Stage.zoom`（`Z`）

図の箱を、箱の位置から図いっぱい（`PANEL = { x: 30, y: 56, w: 900, h: 478 }`）へ 0.7 秒で広がる板で開く。

| 関数 | 中身 |
|---|---|
| `make(svg, [消す図の部品…])` | 板の置き場。setup の最後で作る（板が図の最前面に乗る）。`.fade` を付けた要素は渡さず、付けていない親で包んで渡す |
| `Zm.add(name, (g) => ({ frame(u, settled) {} }))` | 板を作る。`u` は開き切ってからの秒、`settled` は止めている人向けの決まった姿 |
| `one(ctx, name, src, t0)` | 段階に入って t0 秒後に箱 `src = { x, y, w, h }` から開く板の状態。止めているときは開き切った姿 |
| `run(Zm, z)` | 毎フレーム呼ぶ。z が null なら閉じる。`{ src, f: 0, t }` なら閉じたまま箱に脈打つ合図の枠 |
| `title(g, 題, 説明, href, リンクの文字)`・`bit(parent, x, y, w, h, 字の大きさ)` | 板の見出し（href があれば右上にリンク）・値の箱（`set(0 \| 1 \| '?')`） |

### `Stage.motion`・`Stage.last()`

- `Stage.motion` は `{ playing, speed, auto }`。`playing` が偽のとき、場面は止めたときの姿を描く。動きを減らす設定の人は偽で始まる。
- `Stage.last()` は最後に開いていた所 `{ path, hash, scene, step, title }`（無ければ null）。目次の「続きから」のリンクを作るのに使う。

## 6. クラスと data 属性

色の枠は `e h p r d x`（`x` は強調・変化・注意）。無彩色は `fg mid dim rule soft sf（surface） in（inset） bg`。

| 種類 | クラス |
|---|---|
| 塗り | `f-e f-h f-p f-r f-d f-x f-fg f-mid f-dim f-rule f-soft f-sf f-in f-bg f-none`、薄い塗り `f-e-soft` … `f-x-soft` |
| 線 | `s-e … s-x s-fg s-mid s-dim s-rule s-soft s-sf s-in s-bg s-none` |
| 線の太さ・形 | `w1 w15 w2 w3 w4 w6 w10`、`dash dash2 round` |
| 文字 | 色 `t-dim t-mid t-sf t-e … t-x`、`t-mono t-b`、大きさ `t-xs(10) t-sm(11) t-md(12.5) t-lg(15) t-xl(19) t-xxl(26)`、`t-c`（中央）`t-end`（右寄せ。`t-r` は色の枠 r） |
| 効果 | `fade`（0.35 秒の遷移）`hide`（不透明度 0）`glow` |

| 属性 | 中身 |
|---|---|
| `data-tab` | 場面のタブ名 |
| `data-go`・`data-step` | 押すとその場面へ（`data-step` は 0 始まりの段階） |
| `data-auto` | エンジンが中身を埋める（`.eyebrow`・`.legend`・`.keys`・`.chnav`） |
| `data-hl` | ポインタを重ねている間、値のセレクタが指す要素に `.lit` を付ける（補助。タップでは働かない） |
| `data-measure="next"` | 検証が押して全段階を測るボタン（エンジンが説明欄に付ける） |
| `html[data-store]` | localStorage の名前の頭 |
| `html[data-theme="light" / "dark"]` | 明るい・暗いを固定する（無ければ OS の設定に従う） |

## 7. 検証とページの外から使う入口

`window.oneScreen` は `scripts/verify.mjs` が使う。

| フィールド | 中身 |
|---|---|
| `show(n)` | 場面 n を出す |
| `count` | 場面の数 |
| `cur` | 今の場面と段階（0 始まり） |
| `ctx(n)` | 場面 n の `ctx` |
| `motion` | `Stage.motion` |
