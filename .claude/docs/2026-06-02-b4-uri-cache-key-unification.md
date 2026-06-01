# 変更計画書: B4 — キャッシュキーを `uri.toString()` に統一しスキーム衝突を防ぐ

## 概要

`src/comments.ts` と `src/diagnostic-line.ts` は、ドキュメントごとのキャッシュ（`cache: Map<string, ScanMatch[]>` / `lineOpts: Map<string, ILineOptions[]>`）とアクティブエディタ判定のキーに **`uri.path`** を使用している。一方 `src/bookmark.ts`・`src/markers-tree.ts`・`extension.ts` の各イベントハンドラは **`uri.toString()`** を使用しており、キーの導出方法が不統一である。

`uri.path` はスキーム（`file:` / `git:` / `untitled:` 等）とクエリ・フラグメントを無視するため、**同一パスを別スキームで開いた場合（例: Git の差分ビューと作業ツリーの同一ファイル）にキャッシュエントリが衝突する**。さらに `showForDocument` / `showLineDecoratorForDocument` のアクティブエディタ判定も `path` 比較のため、片方のビュー向けの装飾がもう片方のビューに適用され得る。

本変更では、`comments.ts` と `diagnostic-line.ts` 内の **キャッシュキー・アクティブエディタ判定** を `uri.toString()` に統一する。

## スコープの明確化（重要）

`uri.path` の使用箇所には 2 種類あり、**今回変更するのはキャッシュキー／一致判定のみ**。グロブ除外マッチング用の `.path` は変更しない。

- `comment-scanner.ts:230` の `isExcluded(path, excludeRes)` は、与えられた **パス文字列** を `exclude` グロブ（例 `**/node_modules/**`）と照合する。グロブはパスにマッチさせる必要があるため、`comments.ts:46` の `isExcluded(doc.uri.path, ...)` と `markers-tree.ts:216` の `isExcluded(Uri.parse(uri).path, ...)` は **`.path` のまま維持する**。
- それ以外の「`Map` のキー」「`active.document.uri.path !== uri.path` の一致判定」のみを `toString()` 化する。

## 変更対象ファイル

| ファイル                         | 変更種別 | 変更内容                                                                                                                                  |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| src/comments.ts                  | 変更     | キャッシュキー（`cache` の set/get/delete）とアクティブエディタ判定を `uri.toString()` に変更。`isExcluded` 用の `.path`（46 行目）は維持 |
| src/diagnostic-line.ts           | 変更     | `lineOpts` の set/get/delete キーとアクティブエディタ判定を `uri.toString()` に変更                                                       |
| src/test/diagnostic-line.test.ts | 変更     | 既存ファイルに、別スキーム（同一 path）でキャッシュが衝突しないことの回帰テストケースを追加（テスト容易性次第）                           |

`extension.ts` は **変更不要**。後述のとおり、対象関数はすべて `Uri`（または `TextDocument`）を引数に受け取り、キー文字列を関数内部で導出しているため、呼び出し側は影響を受けない。

## 実装方針

### 1. `src/comments.ts`

以下の **キャッシュキー／一致判定** を `uri.path` → `uri.toString()` に変更する。

- `analyzeDocument`（47 行目 `cache.delete`、50 行目 `cache.set`）— 引数は `TextDocument` なので `doc.uri.toString()`
- `showForDocument`（55 行目の一致判定 `active.document.uri.path !== uri.path`、60 行目 `cache.get`）
- `removeForDocument`（73 行目 `cache.delete`）
- `getTagMatches`（111 行目 `cache.get`）

**維持する箇所**: `analyzeDocument` の 46 行目 `if (isExcluded(doc.uri.path, excludeRes))`。これはグロブ除外判定であり、`.path` が正しい。

変更後の `analyzeDocument` のイメージ:

```typescript
function analyzeDocument(doc: TextDocument): void {
  if (!matcher) return;
  if (isExcluded(doc.uri.path, excludeRes)) {
    // ← 除外判定は .path のまま
    cache.delete(doc.uri.toString()); // ← キーは toString()
    return;
  }
  cache.set(doc.uri.toString(), scanText(doc.getText(), matcher, multilineComments));
}
```

### 2. `src/diagnostic-line.ts`

以下を `uri.path` → `uri.toString()` に変更する。

- `updateForTextDocument`（65 行目 `lineOpts.set`）
- `showLineDecoratorForDocument`（71 行目 `lineOpts.get`、72 行目の一致判定 `active.document.uri.path !== uri.path`）
- `removeForTextDocument`（103 行目 `lineOpts.delete`）

このファイルには `isExcluded` 由来の `.path` は存在しないため、対象 4 箇所すべてを変更する。

### 3. 呼び出し側との整合（確認のみ・コード変更なし）

`extension.ts` の各イベントハンドラは対象関数へ `Uri`／`TextDocument` を渡しており、キー導出は関数内に閉じている。確認済みの呼び出し経路:

- close: `diagLine.removeForTextDocument(doc.uri)` / `better.removeForDocument(doc.uri)`
- delete: `…removeForTextDocument(file)` / `…removeForDocument(file)`（`file` は `Uri`）
- rename: `oldUri` で remove、`newUri` 側は markers-tree のみ
- update: `diagLine.updateForTextDocument(editor.document.uri, …)` → `showLineDecoratorForDocument(editor.document.uri)`
- comments: `better.analyzeDocument(editor.document)` → `showForDocument(editor.document.uri)`

set と delete が同一の `Uri` から同一キーを導出するため、**取りこぼし（キャッシュ残存＝メモリリーク的挙動）は発生しない**。`updateForTextDocument` で set したエディタと `showLineDecoratorForDocument` で参照するエディタは同一 `Uri` のため、`toString()` 化後も一致する。

### 4. テスト

- 既存テスト（`better-comments.test.ts`、`diagnostic-line` 系）は `doc.uri` をそのまま使い回しており、set/get が同一 `Uri` 由来のため **toString 化しても通る**（破壊的変更なし）。
- 回帰テスト案（任意）: 同一 `path` だが異なるスキームの 2 つの `Uri`（例 `untitled:foo` と `file:///foo`、あるいは `Uri.parse` で query を付与した 2 つ）に対し `updateForTextDocument` を呼び、互いのエントリが衝突しない（`removeForTextDocument` が一方だけを消す）ことを確認する。VS Code テスト環境で別スキームの実エディタを開くのは難しいため、`lineOpts` の挙動を直接検証できる形に限定する。

## 副作用・注意事項

- **公開挙動の変化はほぼなし**: 単一ファイルを通常どおり開いている場合、`path` と `toString()` は 1 対 1 対応するため、ユーザーから見た動作は変わらない。差分ビュー等の別スキーム同居時のみ、装飾の取り違えが解消される（改善方向）。
- **キー長の増加**: `toString()` はスキーム付きで `path` より長いが、`Map` キーであり性能影響は無視できる。
- **`isExcluded` の `.path` を誤って変更しないこと**: グロブ照合が壊れ、`exclude` 設定が機能しなくなる。レビュー時の重点確認ポイント。
- ガター（`severityMap` 経路、`extension.ts`）には影響しない。ガターは `Uri` キャッシュを持たず、毎回 `languages.getDiagnostics` から再構築するため。

## Git 運用

- ブランチ: `fix/uri-cache-key-unification`
- コミット分割（コンベンショナルコミット）: 1 コミットにまとめる
  - `fix(comments): key caches by uri.toString() to avoid scheme collisions`
    - `src/comments.ts`（キャッシュキー・一致判定の toString 化、`isExcluded` の `.path` は維持）
    - `src/diagnostic-line.ts`（`lineOpts` キー・一致判定の toString 化）
    - `src/test/diagnostic-line.test.ts`（既存ファイルへ回帰テストケース追加・採用時）

`comments.ts` と `diagnostic-line.ts` は同一の不整合を直す密結合な変更のため 1 コミットにまとめる。

---

## 承認のお願い

上記方針（キャッシュキー／一致判定のみ `toString()` 化、`isExcluded` の `.path` は維持、`extension.ts` はコード変更なし、回帰テストは任意で追加）で問題なければ実装に進みます。

特に確認いただきたい点:

1. 回帰テストを追加するか（VS Code テスト環境では別スキームの実エディタを開きにくいため、`lineOpts` の直接検証に留める案）。不要であればロジック変更のみとします。
