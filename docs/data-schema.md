# データ形式

`data/questions.json` は `schemaVersion`（構造の整数版）、`dataVersion`（問題パックの版）、`questions`（問題配列）を格納する。

| キー | 内容 |
|---|---|
| id | 不変の問題ID。修正・並べ替え・選択肢シャッフルで変更しない。 |
| category / subcategory | 表示用分類。カテゴリ名は `categories.json` に収録。 |
| region / prefecture | 対象がある場合の地域と都道府県。県境・複数地域問題では代表県または空欄。空欄の場合はJSONのnull。 |
| difficulty | 1 初級、2 中級、3 上級、4 超上級。 |
| type | text または image。 |
| question / speechText | 表示テキストと音声用テキスト。 |
| options | 4件。各要素は id、text、speechText を持つ。 |
| correctOptionId | options内の正解のID。表示インデックスは仕様外。 |
| explanation | 回答後に必ず表示する1〜2文。 |
| image | textはnull。imageはpath、alt、sourceIdを持つ。 |
| sourceIds | 出典のID配列。 `sources.json` のキーと対応。 |
| sourceLocator | ページ番号、文化財名、項目などの照合位置。 |
| factKey | 検証用の対象と事実の識別子。プレイヤーに表示しない。 |

`sources.json` と `image-credits.json` はそれぞれID・相対画像パスをキーとする辞書。難問の読みだけを直す場合はIDを据え置く。本文・読み上げ・選択肢をHTMLとして差し込まず、文字列として表示する。同一の問題文で画像を見分ける設問は、画像ファイルとfactKeyの両方が異なるものだけ登録する。
