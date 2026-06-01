# 変更計画書: B3 — 編集後にサイドバーのブックマーク行ラベルが更新されない問題の修正

## 概要

ドキュメント編集（行の挿入・削除）でブックマーク行がシフトしても、サイドバーツリー
（`inline-markers.markers`）のブックマーク表示が更新されない問題を修正する。

`src/bookmark.ts` の `shiftBookmarks` は、編集に応じてブックマークの行番号をシフトし
（`applyShift`）、`persist`（永続化）とガターデコレーションの再描画は行うが、
**`onChanged` コールバックを呼ばない**。

その結果:

- `markersTreeProvider` の `_onDidChangeTreeData` が発火されず、ツリーが再描画されない。
- `lineCache`（各ブックマーク行のテキストプレビュー）が再ロードされない。

ツリー上のラベルは `L{line+1}: {行テキスト}` 形式で、`b.line`（シフト済み）と
`lineCache`（旧 line をキーにした古いテキスト）の両方を参照するため、編集後は
**行番号・行テキストの双方が古い／不整合（`(unavailable)` 表示を含む）**になる。

なお、この古い状態は「保存（`onDidSaveTextDocument`）まで」ではなく、実際には
**次にいずれかのブックマークが toggle/delete されるか、ツリーの全体再スキャン
（可視化＋dirty、設定変更）が走るまで**解消されない。`onDidSaveTextDocument` は
`refreshComments` のみを呼び、ブックマークは再ロードしないため（調査計画書 B3 の
「保存まで古い」という記述はこの点で不正確であり、本計画書で訂正する）。

### 設計意図の検討

調査計画書 B3 では「キー入力ごとのツリー再描画を避ける意図的なパフォーマンス設計の
可能性」が補足されていた。本修正では、この懸念に配慮し以下の 2 点で過剰な再描画を防ぐ:

1. **行が実際に移動／削除されたときだけ通知する**（単一行内の文字編集では `applyShift`
   の結果が元と一致するため通知しない。＝大半のキー入力では何も起きない）。
2. **デバウンスを挟む**（連続改行・行削除のような連続編集をまとめて 1 回の通知に集約）。

これにより「保存時のみ更新」という現状の暗黙の挙動を「編集にほぼ追従しつつ負荷は軽微」
へ改善する。

## 変更対象ファイル

| ファイル                  | 変更種別 | 変更内容                                                                                                    |
| ------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| src/bookmark.ts           | 変更     | `shiftBookmarks` に「変化検出」と「デバウンス付き `onChanged(uri)` 通知」を追加。`dispose` でタイマー解放。 |
| src/test/bookmark.test.ts | 変更     | `shiftBookmarks` がシフト発生時に `onChanged` を呼ぶ／単一行編集では呼ばないことの回帰テストを追加。        |

`extension.ts` の配線（`onBookmarksChanged` → `markersTreeProvider.refreshBookmarks(uri)`）は
既存のまま流用でき、変更不要。`markers-tree.ts` も `refreshBookmarks(uri)` が既に
`lineCache` 再ロード＋イベント発火を行うため変更不要。

## 実装方針

### 1. `shiftBookmarks` での変化検出（`src/bookmark.ts`）

`applyShift` の結果が入力と行番号レベルで一致する場合は、永続化・通知をスキップする。
これにより単一行編集（毎キー入力）での不要な `workspaceState` 書き込みも削減できる
（副次的な最適化）。

```typescript
function sameLines(a: Bookmark[], b: Bookmark[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].line !== b[i].line) return false;
  }
  return true;
}
```

`applyShift` は要素順を保持する（`map`/`filter` のみ）ため、index 同士の比較で十分。

### 2. デバウンス付き通知（`src/bookmark.ts`）

`commit`（toggle/delete）経路の `onChanged` は即時のまま維持し、shift 専用に
デバウンスした通知経路を追加する。複数 uri が編集される可能性に備え `Set` で集約する。

> **重要**: 以下の `shiftNotifyTimer` / `pendingShiftUris` / `scheduleShiftNotify` は
> 必ず `createBookmarkManager` のクロージャ内（既存の `bookmarks` / `index` 等と同じスコープ）
> に定義すること。モジュール直下に置くと、テストで複数インスタンスを生成した際に
> タイマー状態が共有され、リーク・相互干渉の原因になる。

```typescript
let shiftNotifyTimer: ReturnType<typeof setTimeout> | undefined;
const pendingShiftUris = new Set<string>();

function scheduleShiftNotify(uriStr: string): void {
  pendingShiftUris.add(uriStr);
  if (shiftNotifyTimer) clearTimeout(shiftNotifyTimer);
  shiftNotifyTimer = setTimeout(() => {
    shiftNotifyTimer = undefined;
    const uris = [...pendingShiftUris];
    pendingShiftUris.clear();
    for (const u of uris) onChanged(u);
  }, 300);
}
```

デバウンス値は `extension.ts` の更新スケジューラ（200ms）より少し長い **300ms** とする
（ツリー更新はファイルテキスト読み直しを伴うため、連続編集を多めにまとめる狙い）。

### 3. `shiftBookmarks` 本体の更新

```typescript
async function shiftBookmarks(uriStr: string, event: TextDocumentChangeEvent): Promise<void> {
  const fileBookmarks = index.get(uriStr);
  if (!fileBookmarks || fileBookmarks.length === 0) return;

  const shifted = applyShift(fileBookmarks, event.contentChanges);
  if (sameLines(fileBookmarks, shifted)) return; // 行が動いていなければ何もしない

  bookmarks = bookmarks.filter((b) => b.uri !== uriStr).concat(shifted);
  rebuildIndex();
  await persist();
  updateDecorations(window.activeTextEditor);
  scheduleShiftNotify(uriStr);
}
```

### 4. `dispose` の更新

```typescript
function dispose(): void {
  if (shiftNotifyTimer) clearTimeout(shiftNotifyTimer);
  gutterDeco.dispose();
}
```

### 規約・設定

- `class` 禁止・クロージャ＋ファクトリ関数パターンを踏襲（既存 `createBookmarkManager`
  のスコープ内に追加するのみ）。
- `package.json` の `contributes.configuration` への追加は **不要**（バグ修正であり新設定なし。
  デバウンス値はハードコードで十分）。

### `lineCache` 再ロードの正当性

`refreshBookmarks(uri)` → `_loadBookmarkUri(uri)` は、開いているドキュメントがあれば
そのテキスト（未保存の編集を反映）を読むため、編集途中でもプレビュー文字列は最新になる。
ツリー非表示時は `refreshBookmarks` 内で `_dirty = true` にして遅延されるため、
非表示時の無駄なスキャンも起きない。

## 副作用・注意事項

- ブックマークのある行付近で改行追加・行削除を行うと、最大 300ms 後にサイドバーツリーが
  自動更新されるようになる（現状＝更新されない、からの改善方向の変化）。
- 単一行内の文字編集では `sameLines` が真になるため、通知も `workspaceState` 書き込みも
  発生しない（現状は毎回 `persist` していたため、書き込み回数はむしろ減る）。
- `commit`（toggle/clear/delete）経路の即時 `onChanged` 挙動は変更しない。
- shift 通知のデバウンス中に `dispose` された場合でもタイマーを解放するためリークしない。
- 既存の `applyShift` ユニットテスト群は純粋関数のままで影響なし。

## テスト方針

`src/test/bookmark.test.ts` に `shiftBookmarks` 経由の挙動テストを追加する。
`onChanged` はデバウンスされるため、`setTimeout`（>300ms）で待ってから検証する。

- 行を挿入してブックマークがシフトするケース → `onChanged` が対象 uri で呼ばれる。
- 単一行内編集（行数不変）→ `onChanged` が呼ばれない／`workspaceState` の line が不変。
- ブックマークが存在しないファイルへの編集 → 早期 return で `onChanged` が呼ばれない。
- 連続した複数編集 → デバウンスにより `onChanged` が（uri 単位で）1 回に集約される。

`TextDocumentChangeEvent` は `{ document, contentChanges }` の必要最小限を満たすスタブで
渡す（`contentChanges` は `applyShift` が参照する `range.start.line` / `range.end.line` /
`text` を持つ形）。既存テストの `makeContext()` パターンを踏襲する。

検証コマンド: `pnpm run fmt && pnpm run lint`（change-app の必須手順）および `pnpm run test`。

## Git 運用

- ブランチ: `fix/bug-investigation`（調査計画書の方針に準拠。B3 単独で進める場合も同ブランチ）。
- コミット分割（コンベンショナルコミット）:
  - `fix(bookmark): notify markers tree when edits shift bookmark lines`
    - `shiftBookmarks` の変化検出＋デバウンス通知、`dispose` のタイマー解放、回帰テストを含める。
    - 既存挙動が変わる（編集後にツリーが最大 300ms 後へ自動追従するようになる）ため、
      change-app ルールに従いコミット本文へ次の `NOTE:` 行を含める:
      `NOTE: bookmark edits now auto-refresh the markers tree (~300ms debounce); previously the tree stayed stale until a toggle/save-triggered rescan.`
  - テストを分けたい場合は `test(bookmark): cover shiftBookmarks tree-notification` を追加で切る
    （基本は 1 コミットにまとめる方針）。

```

```
