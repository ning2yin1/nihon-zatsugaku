# 日本雑学王｜制作キット

iPhone向けPWA「日本雑学王」を GitHub リポジトリ `nihon-zatsugaku` に実装するための素材です。

1. ZIPを展開し、Codexにフォルダを渡します。
2. `docs/codex-instructions.md` を実装依頼の本文として指定します。
3. `docs/validation-report.md` の確認済み範囲を参照します。特に古い資料に複数の説・読みに注意が必要な場合は、公開前に出典の該当箇所を再確認します。

| 内容 | 場所 |
|---|---|
| 実装指示とゲーム仕様 | `docs/codex-instructions.md`、`docs/game-specification.md` |
| 配色、文字、操作と画面 | `docs/design-guidelines.md`、`mockups/` |
| 2,000問、ジャンル、称号 | `data/questions.json`、`data/categories.json`、`data/ranks.json` |
| 問題出典と画像クレジット | `data/sources.json`、`data/image-credits.json`、`licenses/` |
| 写真、図版、装飾、効果音 | `assets/` |
| 構造を再検証するスクリプト | `python3 tools/validate.py` |

出題セットと各素材はパッケージ内の相対パスで参照できます。仕様とモックアップは実装のための設計資料です。PWAの端末確認は実装後に行います。
