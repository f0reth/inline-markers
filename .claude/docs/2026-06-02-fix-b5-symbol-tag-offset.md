# 変更計画書: B5 — 記号タグのオフセット誤検出を修正

## 概要

`src/comment-scanner.ts` の `scanText` は、検出したタグの絶対オフセットを
**「マッチ全体文字列 `m[0]` の中での `indexOf(tagText)`」** で求めている（L133・L164）。
この方式は「マッチ内で最初に現れる `tagText` の位置」を拾うため、
**プレフィックス装飾にタグと同じ文字が含まれると、実際にマッチしたタグではなく先頭の同一文字を誤って拾い、ハイライト範囲（`tagRange`）が数文字ずれる。**

具体例（`*` タグ使用時）:

| 入力                              | 実際にマッチするタグ位置 | 現状が拾う位置                      |
| --------------------------------- | ------------------------ | ----------------------------------- |
| `// * * note`（単一行）           | 2 個目の `*`（col 5）    | 1 個目の `*`（col 3）— **誤**       |
| `/**\n * * note\n */`（JSDoc 行） | 2 個目の `*`（col 3）    | JSDoc 先頭装飾 `*`（col 1）— **誤** |

単一行パスのプレフィックスは `[ \t*!?]*`、ブロック内パスは `^[ \t]*\*?[ \t]*` を許容するため、
`*` / `!` / `?` の記号タグでのみ顕在化する狭いエッジケース（既定の一般的なコメントではまず起きない）。

## 根本原因

タグ位置を「マッチ済みテキストの再検索（`indexOf`）」で推定している点。
正しい位置はキャプチャグループ自身のマッチ開始オフセットであり、推定する必要はない。

各分岐ブランチ（`singleLineBranch` / `blockInnerBranch`）はタグトークンを**ちょうど 1 つのキャプチャグループ**として持つ設計（コメント L44-45 参照）なので、
そのグループの開始オフセットを直接利用できる。

## 修正方針

正規表現に `d` フラグ（`hasIndices`）を付与し、`RegExpExecArray.indices[group]` から
タグキャプチャグループの**正確な開始オフセット**を取得する。`indexOf` による再検索を全廃する。

- `target` / `lib` は `ESNext`（`tsconfig.json`）であり、`d` フラグと `.indices` は型・実行とも利用可能。
- `d` フラグは `g`（global）フラグと独立で、既存の `exec` ループのステートフル挙動には影響しない。
- グループ番号の対応は不変（タグ = グループ `1..tagCount`、メッセージ = グループ `tagCount+1`）。

### 具体的な変更

| 箇所                                   | 現状                                                                                                                                            | 変更後                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `compileMatcher`（`singleLine`）L66-69 | フラグ `"ig"`                                                                                                                                   | フラグ `"igd"`                                                                                                |
| `compileMatcher`（`blockInner`）L70    | フラグ `"gim"`                                                                                                                                  | フラグ `"gimd"`                                                                                               |
| `pickTag` L101-106                     | `{ tagIndex, tagText }` を返す                                                                                                                  | `{ tagIndex, tagText, tagStart }` を返す（`tagStart = m.indices![i]![0]`、exec 対象文字列内の相対オフセット） |
| 単一行パス L133                        | `const tagOffset = m.index + m[0].indexOf(tagText);`                                                                                            | `const tagOffset = tagStart;`（`text` 全体で exec しているので絶対オフセット）                                |
| ブロック内パス L164-166                | `const tagOffsetInLine = im[0].indexOf(tagText); if (tagOffsetInLine < 0) continue; const tagOffset = baseOffset + im.index + tagOffsetInLine;` | `const tagOffset = baseOffset + tagStart;`（`im` は `inner` で exec しているので `baseOffset` を加算）        |

`pickTag` は `m[i] !== undefined` を確認したうえで `m.indices![i]![0]` を参照するため、
グループは必ずマッチ済みで非ヌルアサーションは安全（`.oxlintrc.json` に非ヌルアサーション自体を禁ずるルールは無い）。

ブロック内パスの `if (tagOffsetInLine < 0) continue;` ガードは、`indices` 方式では
グループ一致が保証されるため不要となり削除する。

### 重複排除（`used` Set）への影響

ブロック開始行に書かれたタグ（例 `/* TODO: x` ... `*/`）は、単一行パスとブロックパスの両方で検出される。
現状は `used` Set に同一の `tagOffset` を入れて二重計上を防いでいる。
修正後は両パスとも**同一のキャプチャグループ絶対オフセット**を算出するため、重複排除はむしろ堅牢になる。
既存テスト「tag on a block opening line is reported once」「block start-line tag absolute offset matches single-line scanning」で担保される。

## 変更対象ファイル

| ファイル                           | 変更種別 | 変更内容                                                                                                                        |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/comment-scanner.ts`           | 変更     | `d` フラグ付与、`pickTag` が `tagStart` を返す、2 箇所のオフセット算出を `indexOf` からグループオフセットへ置換、不要ガード削除 |
| `src/test/comment-scanner.test.ts` | 追加     | B5 回帰テスト（単一行・JSDoc の両方で記号タグの `tagRange` 位置を検証）                                                         |

`package.json` の `contributes.configuration` への追加は不要（バグ修正のみ、新設定なし）。

## 追加する回帰テスト（案）

`comment-scanner — offsets / line index` スイートに追加:

```typescript
test("symbol tag offset is the matched tag, not a duplicate char in the prefix", () => {
  // "// * " のプレフィックス装飾 '*'（col 3）ではなく、実タグ '*'（col 5）を指す
  const r = scan("// * * note");
  const star = r.find((x) => x.tagIndex === 4)!;
  assert.strictEqual(star.tagRange.startCharacter, 5);
  assert.strictEqual(star.message, "note");
});

test("JSDoc leading '*' is not mistaken for the symbol tag", () => {
  // 行 " * * note" の先頭装飾 '*'（col 1）ではなく、2 個目 '*'（col 3）を指す
  const r = scan("/**\n * * note\n */");
  const star = r.find((x) => x.tagIndex === 4 && x.tagRange.startLine === 1)!;
  assert.strictEqual(star.tagRange.startCharacter, 3);
});
```

既存テスト（`tagRange covers exactly the tag token`, `block start-line tag absolute offset matches single-line scanning` など）は値が変わらないため、回帰なく通る想定。

## 副作用・注意事項

- 振る舞いの変化は **記号タグかつプレフィックスに同一文字が含まれる場合の `tagRange`／`range` 開始位置のみ**。これまでずれていたハイライト位置が正しくなる（改善方向）。
- 既定タグ・通常のコメントでは出力に差は出ない。
- `d` フラグはパフォーマンスへの影響が軽微（`indices` 構築コストはマッチ毎で、スキャン規模では無視できる）。
- `class` 禁止規約・ファクトリ関数パターンに変更なし。

## Git 運用

- ブランチ: `fix/b5-symbol-tag-offset`
- コミット分割（コンベンショナルコミット）:
  - `fix(comment-scanner): derive symbol-tag offset from capture group indices`
    - 実装 + 回帰テストを 1 コミットにまとめる（テストが修正の妥当性を示すため）

## 承認のお願い

上記方針（`d` フラグ + `indices` 方式）で実装してよいか確認をお願いします。
代替案として `indexOf` を使わず「グループ位置を手計算する」方式もありますが、可読性・正確性の点で `indices` 方式を推奨します。
