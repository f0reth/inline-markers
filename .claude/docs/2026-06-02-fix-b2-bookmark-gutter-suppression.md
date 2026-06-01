# 変更計画書: B2 — ブックマークのトグルでガターアイコンの抑制が更新されない

## 概要

`updateDiagnosticsOnly`（`src/extension.ts`）は、ブックマーク行の診断ガターアイコンを
`if (!bookmarkedLines.has(line))` によって抑制している。これはブックマークアイコンと診断アイコンが
ガターの同一スロットで衝突しないための処理である。

しかし、ブックマークの toggle / 個別削除 / ファイル単位削除 / 全削除はすべて
`bookmark.ts` の `commit()` → `updateDecorations()` + `onChanged()` を通るだけで、
`updateDiagnosticsOnly` を呼び出さない。

その結果、診断のある行にブックマークを付け外ししても、ガターの抑制状態が
**次回の診断更新（`onDidChangeDiagnostics`）やエディタ切替まで古いまま**になり、
診断アイコンが消えたまま／意図せず重なったままになる。

本計画では、ブックマーク変更がアクティブエディタに影響する場合に限り、
診断のみの再描画（`updateDiagnosticsOnly`）を走らせて抑制状態を即時に同期させる。

## 変更対象ファイル

| ファイル         | 変更種別 | 変更内容                                                                                                                                           |
| ---------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| src/extension.ts | 変更     | `onBookmarksChanged` コールバックに、対象 uri がアクティブエディタと一致する場合の `updateDiagnosticsOnly(window.activeTextEditor)` 呼び出しを追加 |

> `src/bookmark.ts` への変更は不要。既存の `commit()` → `onChanged(uri)` 経路をそのまま利用する
> （`toggle`/`deleteBookmark`/`clearFile` は uri を渡し、`clearAll` は `undefined` を渡す。
> いずれも現状の引数のまま、`extension.ts` 側のコールバックで分岐できる）。

## 実装方針

`src/extension.ts:47-50` の `onBookmarksChanged` を以下のように拡張する。

```typescript
onBookmarksChanged = (uri?) => {
  if (uri) markersTreeProvider.refreshBookmarks(uri);
  else markersTreeProvider.refreshBookmarks();

  // ブックマーク行の診断ガターアイコン抑制を即時に再計算する。
  // uri 指定なし（全削除）はすべてのファイルが対象なのでアクティブエディタを常に更新する。
  const active = window.activeTextEditor;
  if (active && (uri === undefined || uri === active.document.uri.toString())) {
    updateDiagnosticsOnly(active);
  }
};
```

### 設計上の判断

- **呼び出し順序**: `commit()` 内で `updateDecorations(window.activeTextEditor)`（ブックマークアイコン更新）
  → `onChanged(uri)` の順に実行されるため、本コールバック内の `updateDiagnosticsOnly` は
  ブックマーク装飾が反映された後に走る。`getBookmarkedLines` は `commit` 冒頭の `rebuildIndex()` 後の
  最新インデックスを参照するため、抑制計算は正しい状態で行われる。
- **関数参照**: `onBookmarksChanged` は実行時にのみ呼ばれるクロージャであり、`updateDiagnosticsOnly` は
  `activate` 内の関数宣言（巻き上げ対象）なので、テキスト上は後方に定義されていても参照可能。
- **負荷**: 更新対象はアクティブエディタ 1 つのみ、かつ診断のみの再描画。ブックマーク操作は
  ユーザーの離散的な操作でありデバウンスは不要。
- `package.json` の `contributes.configuration` への追加は **不要**（バグ修正であり新設定を伴わない）。
- `class` 禁止・ファクトリ関数パターンの規約はそのまま維持（`extension.ts` 内の既存クロージャを拡張するのみ）。

## 副作用・注意事項

- ブックマークの付け外し時に、アクティブエディタに対して診断ガター＋インライン行の再描画が走るようになる。
  これは意図した改善であり、`diagLineEnabled` が false の場合はインライン行は再描画されない（既存ガード踏襲）。
- `clearAll`（uri 未指定）では常にアクティブエディタを更新する。アクティブエディタが
  クリア対象に含まれない場合でも `updateDiagnosticsOnly` を 1 回呼ぶだけで実害はなく、安全側に倒す。
- 無限ループの懸念なし：`updateDiagnosticsOnly` はブックマーク変更を発火しない。
- B3（`shiftBookmarks` が `onChanged` を呼ばない件）は本計画の対象外。`shiftBookmarks` は
  `commit` を経由しないため、本変更によるツリー／診断の再描画への影響はない。

### テストについて

ガター装飾の抑制状態は VS Code API から読み取れない（`setDecorations` の結果を検証する手段がない）ため、
本修正の **自動回帰テストは実務上困難**。投資対効果が低いため、自動テストは追加せず、以下の手順で
手動確認することを推奨する（実装承認後、必要なら別途相談）。

1. 診断（error/warn 等）が出ている行にカーソルを置き、`inline-markers.bookmark.toggle` を実行。
2. ブックマークアイコンが表示され、その行の診断ガターアイコンが抑制される（消える）ことを確認。
3. 再度 toggle してブックマークを外すと、診断ガターアイコンが**即座に**復帰することを確認
   （従来はエディタ切替や次の診断更新まで復帰しなかった）。

## Git 運用

- ブランチ: `fix/b2-bookmark-gutter-suppression`
- コミット（コンベンショナルコミット形式、単一コミット想定）:
  - `fix(extension): refresh gutter suppression on bookmark change`
  - 本修正はブックマーク付け外し時にアクティブエディタの診断ガター＋インライン行が再描画される
    挙動変更を伴うため、change-app ルールに従いコミット本文に以下の `NOTE:` 行を含める：
    - `NOTE: bookmark toggle/delete/clear now re-renders the active editor's diagnostic gutter and inline line immediately`

---

## 承認のお願い

上記方針で B2 を修正してよいか確認してほしい。特に以下の判断について意見があれば指示を：

- `clearAll`（uri 未指定）時に常にアクティブエディタを更新する方針でよいか。
- 自動テストは追加せず手動確認とする方針でよいか。
