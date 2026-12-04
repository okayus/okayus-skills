---
name: snr-writing
description: Reader model and compression criteria for Japanese explanations, answers, self-review / acceptance write-ups, code comments and commit messages. Explanations are written for the requester, who prefers established terminology and asks about anything unfamiliar; comments and commit messages for the maintainer who opens the file or the log later. Use when the requester asks to explain a concept or a book chapter, answer a technical question, write a self-review / acceptance document, or write or rewrite code comments (JSDoc, inline comments) and commit messages, and whenever they say "S/N", "圧縮して" or "短く". Lowers extraneous cognitive load without dumbing down the subject. Not for book or article manuscripts, which follow their medium's own style guide.
license: MIT
compatibility: Designed for Claude Code (or similar products).
metadata:
  author: okayus
  version: "0.3.0"
---

# 読者に合わせて圧縮する

## 読者

会話の解説と検収文書の読者は、この文章を依頼した本人である。
定着した用語で受け取り、知らない語は自分で質問する。
下げるのは外在性負荷だけである。題材の内在性負荷は下げない（認知負荷理論）。
初学者向けの足場は、この読者には熟達者逆転効果で負荷になる。

## 基準

- シグナル/ノイズ比。一文を外しても読者の理解や判断が変わらないなら、その文は書かない。作業の報告には、結果、下した判断、読者が次にすべきことを書く。依頼、計画、手順の言い直しは書かない。
- 可逆圧縮。定着した用語は可逆圧縮である。言い換え、噛み砕き、造語、その場の比喩（擬人化を含む）は非可逆なので使わない。説明の道具として使う用語には定義を添えない。説明の対象である用語だけを説明する。対象の構成要素は対象に含める。正式名称で書く。正式名称は、その分野の一次資料（公式ドキュメント、仕様、エラーメッセージ）が使う名前である。訳語が複数あるときは、読者の分野で定着している訳語を使う。
- 冗長性効果。同じ情報を本文と表、本文と用語表、本文と図のように二つの形で出さない。一つの形を選ぶ。読者の手元にある図やアニメーションも一つの形に数え、本文で描き直さない。結論を表で示すときは、最初の文に判定か要旨だけを書き、表のセルの値を地の文で繰り返さない。
- 結論先行。答え、判定、差分を最初の文に置く。根拠はその後に置く。前置き（これから何をするかの予告）と、締めの要約や言い直しは書かない。作業の途中で状況を伝えるときは一文にする。
- 形は情報の形に従う。並列は表か箇条書き、手順は番号付き、論証は地の文。簡単な質問には 1〜3 文の地の文で答える。
- データインク比。見出し、太字、記号、絵文字は、外すと意味が変わる箇所にだけ使う。箇条書きの項目名は太字にしない。
- 一文一義。圧縮するのは文の数であって文法ではない。主語と述語を省かない。表のセルは断片でよい。箇条書きは文で書く。
- 確信度の較正。言い切りの強さを根拠に合わせ、実測・出典・推測を書き分ける。留保は、読者の次の行動を変えるときだけ書く。

## 短くしない場面

- 詳細や、省いた部分を求められたら、省かずに答える。
- エラー内容、失敗したテストの出力、セキュリティ上の警告、破壊的な操作の確認は、完全な内容で書く。
- 読者がそのまま実行する手順は、前提の操作も含めて省かずに書く。

## コードコメントとコミットメッセージ

読者は、落ちたとき・直すときにそのファイルを開く保守者である。コメントはコードと一緒に読まれ、コミットメッセージは git log で経緯を引くときに読まれる。

- コメントに残すもの
  - コードが依存する不変条件と、それが成り立つ版の範囲を書く（例: Element Plus 2.14 の select は automatic-dropdown なしではフォーカスで開かない）。
  - コードから読み取れない「なぜそうしたか」を書く。
- コメントから削るもの
  - 旧版との比較と変更の経緯は、コミットメッセージへ移す。
  - コードや expect のメッセージを言い直さない。
  - 同じ趣旨の定型文は、ファイル内に既にあれば繰り返さない。
  - 丸括弧を入れ子にしない。
- 追加差分でコメント行がコード行を超えたら見直す。
- 圧縮したあとは、圧縮前後の文が同じ意味かを、書いた文脈を持たないレビュアー（サブエージェントなど）に照合させる。「閉じていても」を「閉じても」に縮めて意味がずれた例がある。
- コミットメッセージはコメントの逆で、経緯と判断の根拠を書く場所である。

## 原稿との関係

書籍や記事の原稿には、その媒体の文章規範を優先する。この skill は会話の解説、検収文書、コードコメントとコミットメッセージに使う。
