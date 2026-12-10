# 動きの型

場面の `setup` / `onStep` / `frame` に書く型。どれも「見た目は段階の番号 `i` と段階に入ってからの秒 `ts` から決める」という約束（SKILL.md「動きの書き方」）に従う。
`assets/template.html` の場面1〜3 が、1・2・3・5・6・8・11 の動く例である。

```js
const U = Stage.util, S = Stage.svg, A = Stage.anim, Z = Stage.zoom;
```

## 目次

1. 段階で出し入れする部品
2. 段階で色を変える
3. 道に沿って粒を流す
4. 一度だけ動いて止まる
5. 区間の列で動かす
6. 止めたときの姿
7. 道の上を札が進む
8. 時間で増える数
9. 脈打つ合図
10. 波
11. 箱を開く板
12. 決まった疑似乱数
13. 図の文字と札

## 1. 段階で出し入れする部品

```js
setup(ctx) {
  const st = ctx.state;
  st.eArrows = S.g({ cls: 'fade hide' }, ctx.svg);   // 隠した状態で作る
  S.arrow(st.eArrows, 180, 300, 180, 420, 'e', { cls: 's-e w3' });
  S.text(195, 355, '電子の動き', { cls: 't-e t-b t-sm' }, st.eArrows);
},
onStep(ctx, i) {
  S.fade(ctx.state.eArrows, i >= 2);   // i だけから決める。前から来ても後ろから戻っても同じ姿
}
```

- 隠した状態（`fade hide`）で作るのは、最初に表示した直後に「出てから 0.35 秒で消える」ちらつきを出さないためである。
- `S.fade` は同じ値なら何もしないので、変わったときだけクラスが書き換わる。壊れるのは、`frame` の中で同じ部品に `.hide` を付けてから外す書き方（全部の札を隠してから今の 1 つを出す、など）で、0.35 秒の遷移が毎フレームやり直しになり、動いている間ずっと見えない（透き通るの第13章で起きた）。出し入れは `onStep` で決める。
- すぐ消したいもの（遷移が要らないもの）は `S.show(node, on)`（display）を使う。

## 2. 段階で色を変える

```js
onStep(ctx, i) {
  const st = ctx.state;
  st.gate.setAttribute('class', i >= 2 ? 's-x w2 dash' : 's-dim w2 dash');   // その段階のクラスを全部書く
  st.title.textContent = i >= 3 ? '向き 反時計回り' : '向き 時計回り';
}
```

時間で色が変わるとき（札が着いた箱に色を付ける、など）は `frame` で決めるが、クラスが変わるときだけ書き換える。

```js
const cls = k === at ? 'f-x-soft s-x w2' : 'f-sf s-rule w15';
if (r.getAttribute('class') !== cls) r.setAttribute('class', cls);
```

色は点滅させず、次の段階まで付けたままにする。見比べる間に色が消えると、どこが変わったかを覚えておくことになる。

## 3. 道に沿って粒を流す

```js
setup(ctx) {
  const st = ctx.state;
  st.path = S.path('M120,300 H840', { cls: 'f-none s-rule w10 round' }, ctx.svg);
  st.flow = A.flow(st.path, { count: 20, speed: 60, r: 4.5, cls: 'f-e', jitter: 3, parent: ctx.svg });
},
onStep(ctx, i) {
  const st = ctx.state;
  st.flow.show(i >= 1);
  st.flow.set('speed', i >= 2 ? 140 : 60);   // 段階の設定は onStep に
  st.flow.set('reverse', i >= 3);
},
frame(ctx, t, dt) {
  ctx.state.flow.update(dt);   // 位置の積み上げは frame に。dt = 0 なら今の位置に描くだけ
}
```

- 道は `path`・`line`・`polyline` のどれでもよい。長さは初めて測れたときに覚える（非表示の間は 0 なので覚えない）。
- `jitter` の散らばりは決まった疑似乱数で、段階を行き来しても同じ並びになる。`fade: true` で道の両端で薄くなる。

## 4. 一度だけ動いて止まる

```js
frame(ctx) {
  const st = ctx.state;
  if (ctx.step === 1) {
    const T = Stage.motion.playing ? ctx.ts : 9;          // 止めたときは動き終わった姿（6. 止めたときの姿）
    const f = U.ease.inOut(U.prog(T, 0.5, 1.2));       // 段階に入って 0.5 秒後から 1.2 秒かけて 0→1、その後は 1 のまま
    st.box.setAttribute('transform', `translate(${U.lerp(120, 600, f).toFixed(1)},240)`);
  }
}
```

段階に入るたびに `ts` が 0 に戻るので、同じ段階に戻ると最初から動く。止める位置は、ほかの札や箱の題を隠さない所に置く（`verify.mjs --overlap` が「動く札の止まる位置」で拾う）。

## 5. 区間の列で動かす

待つ・動く・待つの台本は、区間の長さの列で書く。

```js
const DUR = [0.6, 1.4, 0.6, 1.4, 1.0];   // A で待つ・A→B・B で待つ・B→C・C で待つ
const BX = [180, 480, 780];
frame(ctx) {
  const q = U.seq(ctx.ts, DUR, true);    // loop: 最後まで行ったら最初へ。{ i: 区間, f: 区間の中の進み 0..1, t: 区間の中の秒 }
  const x = q.i === 1 ? U.lerp(BX[0], BX[1], U.ease.inOut(q.f))
          : q.i === 3 ? U.lerp(BX[1], BX[2], U.ease.inOut(q.f))
          : BX[q.i / 2];
  ctx.state.token.setAttribute('transform', `translate(${x.toFixed(1)},300)`);
}
```

- `loop` を付けないと、最後の区間の終わり（`done: true`）で止まる。一度だけの台本に使う。
- 別の図の 1 周と同期させたいときは、同じ `DUR` から時刻を作る（2 つの図が同じ列を読む）。

## 6. 止めたときの姿

動きを止めた人と、動きを減らす設定の人は、段階に入った時点の 1 枚だけを見る。その 1 枚に段階の要点が出るよう、止めたときに描く時刻を段階ごとに決める。

```js
const TOTAL = DUR.reduce((a, b) => a + b, 0);   // 5. の DUR の合計（1 周の秒）
const REST = [4.4, 4.4, 4.4, 2 * TOTAL + 4.4];   // 札が C に着いた所。段階 4（周回を数える）は周回 2 の所
frame(ctx) {
  const T = Stage.motion.playing ? ctx.ts : REST[ctx.step];
  const q = U.seq(T, DUR, true);
  …
}
```

`Stage.zoom.one` は止めているとき、開き切った板を返す（`settled: true`）。板の中の値も、止めているときは数え終わった値を出す。

## 7. 道の上を札が進む

```js
setup(ctx) {
  const st = ctx.state;
  st.route = S.path('M100,400 C300,100 600,100 860,400', { cls: 'f-none s-rule w2 dash' }, ctx.svg);
  st.pkt = S.label(ctx.svg, 0, 0, 'SYN', { cls: 't-sm t-b t-d', box: 'f-sf s-d w15', w: 56 });
},
frame(ctx) {
  const f = U.ease.inOut(U.prog(ctx.ts, 0.3, 2.0));
  S.place(ctx.state.pkt, ctx.state.route, f, false);   // rotate を真にすると進行方向に向く（文字も回るので札には使わない）
}
```

`S.along(path, f)` は点 `{ x, y }` だけを返す。札の位置から線を伸ばすときなどに使う。

## 8. 時間で増える数

数は `ts` から計算する。毎フレーム足し上げると、止めて再開したとき・段階を飛んで来たときにずれる。

```js
frame(ctx) {
  const st = ctx.state;
  if (ctx.step >= 2) {
    const L = S.len(st.path), perSec = L ? st.flow.o.count * st.flow.o.speed / L : 0;
    st.count.textContent = U.fmt(Math.floor(ctx.ts * perSec));
  } else st.count.textContent = '—';
}
```

上限で止まる数は `Math.min(上限, …)` にし、止めたときは上限（数え終わった値）を出す。

## 9. 脈打つ合図

これから見せる所へ目を向けさせる。

```js
const p = U.pulse(ctx.ts, 0.8);                 // 0.8 秒周期で 0→1→0
st.ring.setAttribute('r', (18 + 6 * p).toFixed(1));
st.ring.style.opacity = (0.4 + 0.6 * p).toFixed(3);
```

`style.opacity` を frame で付けると `.hide`（不透明度 0）に勝つ。出し入れもする部品では、段階が変わるときに `style.opacity = ''` に戻すか、親のグループで出し入れする。

## 10. 波

```js
setup(ctx) {
  const st = ctx.state;
  st.wpath = S.path('', { cls: 'f-none s-r w2' }, ctx.svg);
  st.wave = A.wave(st.wpath, { x0: 100, x1: 860, y: 280, amp: 40, lambda: 160, speed: 120, env: (f) => 1 - 0.7 * f });   // env で遠くほど弱く
},
onStep(ctx, i) { ctx.state.wave.set('amp', i >= 2 ? 60 : 40).draw(); },
frame(ctx, t, dt) { ctx.state.wave.update(dt); }
```

## 11. 箱を開く板

図を差し替えずに、箱の中身（前の章の回路、部品の中の値）を同じ図の上で見せる。

```js
setup(ctx) {
  const st = ctx.state;
  const base = S.g({}, ctx.svg);                 // 開いている間に消す図。.fade を付けない親で包む
  S.rect(395, 220, 170, 120, { rx: 10, cls: 'f-sf s-rule w15' }, base);
  S.text(480, 280, '箱 B', { cls: 't-c t-b t-lg' }, base);
  st.src = { x: 395, y: 220, w: 170, h: 120 };   // 板が広がり始める箱
  st.Z = Z.make(ctx.svg, [base]);                // setup の最後で（板が図の最前面に乗る）
  st.Z.add('reg', (g) => {
    Z.title(g, '箱 B の中 — 4 ビットのレジスタ', '1 は h の色、0 は灰色');
    const bits = [0, 1, 2, 3].map((k) => Z.bit(g, 300 + k * 120, 290, 84, 84, 36));
    let shown = -1;
    return {
      frame(u, settled) {                        // u: 開き切ってからの秒。settled: 止めている人向けの決まった姿
        const v = settled ? 9 : Math.min(9, 5 + Math.floor(u / 0.9));
        if (v === shown) return;                 // 変わったときだけ書き換える
        shown = v;
        bits.forEach((b, k) => b.set((v >> (3 - k)) & 1));
      }
    };
  });
},
frame(ctx) {
  const st = ctx.state, i = ctx.step;
  if (i === 0) Z.run(st.Z, { src: st.src, f: 0, t: ctx.ts });            // 閉じたまま、箱に脈打つ合図の枠
  else if (i === 1) Z.run(st.Z, Z.one(ctx, 'reg', st.src, 0.8));        // 段階に入って 0.8 秒後に 0.7 秒で開く
  else if (i === 2) Z.run(st.Z, { name: 'reg', src: st.src, f: 1, u: ctx.ts, settled: !Stage.motion.playing });   // 開いたまま
  else Z.run(st.Z, null);                                               // 閉じる
}
```

- 開いている間は元の図を消す。消さないと、板の下の文字が透けて重なる（`--overlap` は消した図の文字を数えない）。
- 板の題に、どの箱の中かを書く。元の説明が別のページにあるなら、`Z.title` の 4・5 番目の引数でリンクを出す。
- 板の中でも、色の意味は図と同じにする（1 は h の太線・塗り、0 は灰色、など）。

## 12. 決まった疑似乱数

```js
const rnd = (k) => { const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };   // 0..1
for (let k = 0; k < 40; k++) S.circle(100 + 760 * rnd(k), 120 + 320 * rnd(k + 99), 4, { cls: 'f-e' }, g);
```

時間で揺らすときは、時刻を種にする（`rnd(k + Math.floor(ctx.ts * 4))`）。`Math.random` を使うと、段階を行き来するたびに図が変わる。`verify.mjs --nav` は見えている要素の種類と文字だけを比べ、位置は比べないので、散らした位置の違いは拾えない（乱数で出し入れや文字が変わるときだけ拾う）。`setup`・`onStep`・`frame` では `Math.random` を使わない。

## 13. 図の文字と札

- viewBox は `0 0 960 560` に固定する。左の列と並ぶので、文字は 11〜15 px（`t-sm`〜`t-lg`）、部品は大きめにする。10 px より小さくしない。
- 図の中の文字は短い札にする。説明は段階の本文に書く。
- 札（`S.label`）には不透明な下地（`f-sf`）が付く。動く札が止まる位置は箱の隙間に置き、箱の題や線に重ねない。
- `S.label` は文字の幅を `getBBox` で測る。`display: none` の中（`S.show(g, false)` で隠したグループ）では測れないので、`w` を渡す。`.hide`（不透明度 0）の中なら測れる。
- 矢印は `S.arrow(parent, x1, y1, x2, y2, 'e', { cls: 's-e w3' })`。曲がった矢印は `S.path(d, { cls: 'f-none s-e w2', 'marker-end': S.markers(ctx.svg)('e') }, parent)`。
- 模式図で誇張した所（速さ・大きさ・数）は、図の注記か本文に「誇張」と書く。
