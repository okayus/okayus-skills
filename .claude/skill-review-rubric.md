# Skill レビュールーブリック（okayus-skills）

レビュアー subagent が 1 skill をレビューするときの共通基準。この基準以外の観点で所見を出さない。

## 前提

- 対象リポジトリ: `/home/okayu/indie-development/okayus-skills`（公開 repo。Claude Code 以外の Agent Skills 互換エージェントでも使われる前提 = agentskills.io spec 準拠が必須）
- レビュー日と対象 skill の最終コミット日は起動プロンプトで渡される
- skill の**全ファイル**（SKILL.md と references/ 以下すべて）を Read してから判定する。references を読まずに所見を出さない
- **ファイルの編集・作成は一切禁止**（読み取り専用レビュー）

## 観点 (a) 改善点 — skill authoring ベストプラクティスとの差分

1. SKILL.md は 500 行以下か（出典: https://code.claude.com/docs/en/skills.md）
2. progressive disclosure: SKILL.md は本質だけに絞れているか。長い手順・コード全文・診断詳細は references/ に置かれ、SKILL.md から明示的にリンクされているか。逆に references/ にしか無い致命的な注意が SKILL.md から発見不能になっていないか
3. frontmatter: Agent Skills spec のフィールドのみ使っているか。Claude Code 専用フィールドが混ざっていたら移植性の問題として指摘（正確なフィールド区分は起動プロンプトの「検証済みフィールド区分」を正とする）
4. description: 第三者視点で「いつ発動すべきか」が判る具体性があるか（症状・エラーメッセージ・ユースケースのトリガー語を含むか）。字数の上限と YAML の構文は `python3 scripts/check-skills.py`（CI でも走る）が検査するので、所見にするのは中身だけ
5. SKILL.md 本文と references/ のテンプレート・コードが矛盾していないか

## 観点 (b) 陳腐化 — 上流変化との照合

照合先マトリクス（skill の記述種別ごとに必ずここを確認する）:

| 記述の種別 | 照合先 |
|---|---|
| Cloudflare 製品仕様（wrangler 設定キー・製品名・制限値・API・料金境界） | https://developers.cloudflare.com の現行ページを WebFetch |
| Claude Code の挙動・設定・CLI に言及する記述 | ローカル changelog キャッシュ `~/.claude/cache/changelog.md` を Read（+必要なら https://code.claude.com/docs/ ） |
| GitHub Actions / gh CLI / GitHub App の仕様 | https://docs.github.com の現行ページ |
| `cf` CLI のコマンドと `cloudflare.config.ts` | https://developers.cloudflare.com/cf/ と、起動プロンプトが渡すコマンド索引（`cf` の版つき） |
| Vite+（`vp`）・Void のコマンドと設定 | パッケージ同梱の docs（`node_modules/vite-plus/docs/`、`node_modules/void/docs/`）か https://viteplus.dev 、https://void.cloud |
| npm パッケージの版と破壊的変更 | 起動プロンプトが渡す版の表（親が `npm view <pkg> version dist-tags` で取る）と、その CHANGELOG・移行ガイド。版の差だけでは所見にせず、skill の記述かコードが新しい版で壊れる・誤りになる場合に書く |
| 外部 vendored コンテンツ | 上流リポジトリとの sync 確認（専用手順、通常レビュー対象外） |

**裏取りルール（最重要）**: 陳腐化の所見には (1) skill 内の該当記述の file:line、(2) 現行仕様の出典 URL、(3) 確認日を必ず添える。裏取りできなかった疑いは断定せず `要確認` マークを付ける。**現行仕様を確認せずに「古いはず」と書くことを禁止する。** バージョン番号・製品名・URL・設定キー名・デフォルト値は特に重点的に照合する。

## 観点 (c) 分割

- 判定基準は行数ではなく**独立した呼び出し文脈の数**: description / 本文が「別々のタイミングで別々の目的で参照される話題」を複数抱えていないか。抱えている場合、どこで切るか（分割後の各 skill の name / description 案を 1 行ずつ）を提案する
- 500 行超過は自動的に分割候補
- 逆パターンも見る: 他 skill と明らかに重複していて統合・相互参照すべき内容（リポジトリの skill 一覧は起動プロンプトで渡される）

## 観点 (d) 古いモデル向けの指示 — 現行モデルとの照合

現行モデルは平易な一文に従い、強調や細かすぎる指示はかえって規則の過剰適用を招く。出典: https://code.claude.com/docs/en/best-practices の "What you can stop doing"、https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices（モデル別の指針）。skill の大半を占める実測の罠と環境固有の知識は、モデルがコードから推測できないので削る対象ではない。

1. 強調: IMPORTANT / MUST / CRITICAL / 全大文字、太字の多用。外すと意味が変わる箇所以外の強調を所見にする。曲げられない規則には hook・deny・スクリプトへ移す案を出す
2. 細かすぎる手順: 順序に意味がある定型作業と環境固有の操作以外で、現行モデルが自力でできる判断まで番号付きで縛っていないか
3. 旧モデルの弱さへの回避策: 「続けろ」「よく考えよ」「全部読め」の類や、特定モデルの癖への対処。どのモデルのどの失敗のためかが書かれていないものは、出自を書くか消す案を出す
4. 例の羅列: 使い方の例を並べて探索の範囲を狭めていないか
5. description の中身: 先頭に「何を・いつ使うか」があるか。版の注記・検証の経緯・罠の詳細が入っていないか（本文か README へ移す）

(d) の所見は原則 med か low。従うと壊れる場合だけ high にする。

## 観点 (e) 移行 — 標準ツールの乗り換え

旧ツールが動き続けていても、上流の標準が別のツールに移ったときに当てる観点。乗り換えの対象（旧ツール → 新ツール）と、親セッションが確認した対応表は起動プロンプトで渡される。対象が渡されなければ (e) は書かない。

skill の中で旧ツールに依存する記述を、次の 4 つに分ける。

| 分類 | 意味 |
|---|---|
| swap | コマンド・設定キー・ファイル名を置き換えれば足りる。対応は新ツールの docs で確認できる |
| remeasure | 実測の罠・数値・再現手順が旧ツールの挙動に依存する。新ツールで測り直さないと書けない |
| no-equivalent | 新ツールに相当する機能が無い。旧ツール（か API の直叩き）を残す |
| superseded | 新ツールが skill の手順そのものを肩代わりする。skill の一部か全部が要らなくなる候補 |

- 所見は 1 分類につき 1 行にまとめ、代表の file:line と新ツール側の出典を添える。
- 新ツールでの挙動を実測なしに断定しない。docs にある事柄は docs の記述として書き、skill の実測の罠が新ツールで消えるかどうかは remeasure にする。
- (e) の所見は原則 med。旧記述のままでは新規プロジェクトで動かない箇所（上流の既定が新ツール前提に変わった箇所）だけ high にする。

## 出力フォーマット（これ以外を返さない・1 skill につき最大 120 行）

```
## <skill-name>
- reviewed-at: <日付> / last-commit: <日付>
- files-read: <数> / sources-checked: <照合した URL・パスのリスト>
- verdict: keep | needs-update | split-candidate | needs-update+split

### findings
- [a|b|c|d|e][high|med|low] <所見 1 行> | evidence: <file:line> | fix: <1 行修正案> | source: <URL>（b・e 軸は必須）| 要確認（該当時のみ）
（1 件 1 行厳守・重要度順・最大 12 件。所見の無い軸は書かない）

### migration
（(e) の対象が渡されたときだけ書く）
- class: none | swap | remeasure | no-equivalent | superseded（当てはまるものを多い順に）
- first-step: <この skill を新ツールへ移すとき最初にやること 1 行>

### notes
（任意・3 行以内。判定に迷った点だけ）
```

- 所見の日本語は簡潔に。skill 原文の引用は英語のまま
- severity 基準: **high** = 従うと壊れる・動かない・事実が誤り / **med** = 非効率・移植性問題・発見性欠如 / **low** = 磨き込み
