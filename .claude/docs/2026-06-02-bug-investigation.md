# 変更計画書: バグ調査と修正

## 概要

リポジトリ全体（`src/` 配下の全サブシステム）をレビューし、潜在的なバグ・不整合を洗い出した。
`pnpm run lint` はクリーン（0 errors / 0 warnings）。既存ユニットテストも調査時点で実行中（基準確認用）。

以下は **静的レビューで発見した問題点の一覧** と、それぞれの修正方針案である。
重大度の高いものから並べている。どの項目を修正するかは承認時に選択してほしい。

---

## 発見した問題点

### B1. 同一行に複数の診断があるとインライン表示が重なる（重大度: 中〜高）

- 該当: `src/extension.ts:106-119`, `src/diagnostic-line.ts:76-99`
- 内容: `updateDiagnosticsOnly` は診断 1 件ごとに `lineOptions` を push する。同じ行に複数の診断（例: error が 2 件）があると、`showLineDecoratorForDocument` で **同一の行末 range（`[lineEnd, lineEnd]`）を持つ `after` デコレーションが複数生成**される。同一デコレーションタイプ・同一位置の `after` 疑似要素は VS Code 上で重なって描画され、メッセージが読めなくなる（または一部しか表示されない）。
- 修正方針案: 行単位でグルーピングし、1 行につき 1 デコレーションに集約する。
  - 案 A: 行ごとに最も重大度の高い診断 1 件のみ表示。
  - 案 B: 行ごとにメッセージを区切り文字（例 `/`）で連結して 1 件に。
  - いずれも `updateDiagnosticsOnly` 側で `Map<line, ...>` に集約してから push する。

### B2. ブックマークのトグルでガターアイコンの抑制が更新されない（重大度: 中）

- 該当: `src/extension.ts:106-123`、`src/bookmark.ts:90-103`（`commit` → `onChanged` 経路）
- 内容: `updateDiagnosticsOnly` は **ブックマーク行の診断ガターアイコンを抑制**する（`if (!bookmarkedLines.has(line))`）。これはブックマークアイコンと診断アイコンがガターで衝突しないための処理。しかしブックマークの toggle/削除時の経路（`commit` → `onChanged` → `refreshBookmarks` + `updateDecorations`）は **`updateDiagnosticsOnly` を呼ばない**。そのため、診断のある行にブックマークを付け外ししても、次回の診断更新やエディタ切替まで抑制状態が古いままになり、ガターアイコンが意図せず重なる／消えたままになる。
- 修正方針案: ブックマーク変更が現在のアクティブエディタに影響する場合、`updateDiagnosticsOnly(window.activeTextEditor)` を再実行する。`extension.ts` 側の `onBookmarksChanged` コールバック内で、対象 uri がアクティブエディタと一致するときに診断のみ再描画を呼ぶ。

### B3. 編集後にサイドバーのブックマーク行ラベルが更新されない（重大度: 中、設計判断による可能性あり）

- 該当: `src/bookmark.ts:158-167`（`shiftBookmarks`）
- 内容: `shiftBookmarks` は編集に応じてブックマーク行をシフトし、`persist` とガター更新は行うが **`onChanged` を呼ばない**。結果、サイドバーツリーは `_onDidChangeTreeData` が発火されず、また `lineCache`（行テキストのプレビュー）も再ロードされないため、編集後の行番号・行テキストが保存（`onDidSaveTextDocument`）まで古いままになる。
- 補足: これはキー入力ごとのツリー再描画を避ける **意図的なパフォーマンス設計の可能性**がある（`markers-tree.ts` のキャッシュ方針・保存時更新と整合）。
- 修正方針案（必要と判断する場合のみ）: `shiftBookmarks` で実際にシフトが発生したときだけ、デバウンス付きで `onChanged(uri)` を通知する。あるいは現状を「仕様」として明示しドキュメント化する。

### B4. キャッシュキーに `uri.path` を使用しスキーム衝突の可能性（重大度: 低〜中）

- 該当: `src/comments.ts`（`cache` / `showForDocument` のガードが `uri.path`）、`src/diagnostic-line.ts`（`lineOpts` キー・ガードが `uri.path`）
- 対して `src/bookmark.ts`・`src/markers-tree.ts` は `uri.toString()` を使用しており **不統一**。
- 内容: `uri.path` はスキーム（`file:` / `git:` 等）とクエリを無視するため、**同一パスを別スキームで開いた場合（例: Git の差分ビュー）にキャッシュエントリが衝突**する。`showForDocument`/`showLineDecoratorForDocument` のガードも `path` 比較のため、一方の装飾がもう一方のビューに適用され得る。
- 修正方針案: `comments.ts` と `diagnostic-line.ts` のキー・比較を `uri.toString()` に統一する。`removeForDocument`/`removeForTextDocument` の呼び出し側（`extension.ts` の close/delete/rename ハンドラ）と整合させる。

### B5. JSDoc 行内の記号タグでオフセットが誤検出されうる（重大度: 低）

- 該当: `src/comment-scanner.ts:133`, `:164`（`m[0].indexOf(tagText)` / `im[0].indexOf(tagText)`）
- 内容: タグ位置を「マッチ全体の中での `indexOf(tagText)`」で求めているため、**プレフィックス部にタグ文字と同じ文字が含まれると最初の出現を誤って拾う**。例: `*` タグを使用し、JSDoc 行 ` * * note` のように先頭装飾の `*` がある場合、実際にマッチした 2 つ目の `*` ではなく先頭の `*` をタグ範囲としてしまい、ハイライト位置が数文字ずれる。
- 補足: 既定タグ・一般的なコメントではまず顕在化しない狭いエッジケース。
- 修正方針案: `indexOf` ではなくキャプチャグループの位置からタグオフセットを算出する（マッチ全体に対するグループ先頭オフセットを別途求める実装に変更）。修正コストに対して効果が小さいため、優先度は最低。

---

## 変更対象ファイル（修正を行う場合）

| ファイル               | 変更種別 | 対応する問題       |
| ---------------------- | -------- | ------------------ |
| src/extension.ts       | 変更     | B1, B2             |
| src/diagnostic-line.ts | 変更     | B1, B4             |
| src/bookmark.ts        | 変更     | B3                 |
| src/comments.ts        | 変更     | B4                 |
| src/comment-scanner.ts | 変更     | B5                 |
| src/test/\*.test.ts    | 追加     | 各修正の回帰テスト |

## 実装方針

- 既存の `src/` 構成（機能ごとに独立ファイル、`extension.ts` で配線）を維持する。
- `class` 禁止・ファクトリ関数パターンの規約を踏襲する。
- `package.json` の `contributes.configuration` への追加は **不要**（いずれもバグ修正であり新設定を伴わない）。ただし B1 で「最重大度のみ表示／連結表示」を設定可能にしたい場合は別途検討。
- 各修正には対応するユニットテスト（特に B1 の行集約、B4 のキー統一はテスタブル）を追加する。

## 副作用・注意事項

- B1: 同一行の表示が「全件重なり」から「1 件集約」へ変わるため、見え方が変化する（改善方向）。
- B2: ブックマーク操作時に診断の再描画が走るようになる。アクティブエディタ限定・診断のみ更新なので負荷は軽微。
- B3: 修正する場合、編集ごとのツリー更新頻度が上がるためデバウンス必須。設計意図次第では「修正しない」も選択肢。
- B4: キー変更により、既存の close/delete/rename イベント経路すべてで整合を取る必要がある（取りこぼすとキャッシュが残存しメモリリーク的挙動になる）。
- B5: 範囲算出ロジックの変更。既存のスキャナテストを壊さないよう注意。

## Git 運用

- ブランチ: `fix/bug-investigation`（個別修正ごとに分けても可）
- コミット分割方針（コンベンショナルコミット）:
  - `fix(diagnostic-line): collapse multiple diagnostics on a line into one inline message` (B1)
  - `fix(extension): refresh gutter suppression on bookmark toggle` (B2)
  - `fix(bookmark): notify tree on line shift` (B3, 採用時)
  - `fix(comments): key caches by uri.toString() to avoid scheme collisions` (B4)
  - `fix(comment-scanner): derive symbol-tag offset from capture group` (B5, 採用時)

---

## 承認のお願い

上記 B1〜B5 のうち、どれを修正対象とするか指示してほしい。
推奨は **B1・B2・B4 を優先**（明確なバグ・テスト容易）、B3 は設計意図の確認後、B5 は任意。
