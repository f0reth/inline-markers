# Inline Markers

カスタムコメントハイライト、ブックマーク、ガーターアイコン、インライン診断メッセージでコーディングを快適にする VS Code 拡張機能です。

## 主な機能

- **カスタムコメントハイライト**: `TODO`, `FIXME`, `!`, `?`, `*` を色分けして強調表示します。`inline-markers.comments.tags` で任意のタグを定義できます。
- **ブックマーク**: 行にブックマークを付け、キーボードで素早く移動できます。ブックマークはワークスペースごとに保存され、編集に合わせて行位置が追従します。
- **Markers サイドバー**: ブックマークとワークスペース内の `TODO` / `FIXME` などを一覧表示し、クリックで該当箇所へジャンプできます。
- **診断ガーターアイコン**: エラーや警告をエディタの横（ガーター）にアイコンで表示します。
- **インライン診断メッセージ**: エラーや警告のメッセージを、該当する行の末尾に直接表示します。

## 使用方法

### コメントタグ

コメントの先頭に以下のタグを記述するだけで反映されます：

- `// TODO: やることリスト` (オレンジ)
- `// FIXME: 修正が必要なバグ` (桃色)
- `// ! 重要な注意書き` (赤)
- `// ? 疑問点や問い合わせ` (青)
- `// * 強調したい情報` (緑)

ブロックコメントにも対応しています：

```javascript
/*
 * TODO: 複数行にわたるタスク
 * ! 非常に重要な情報
 */
```

`inline-markers.comments.tags` に独自のタグを追加できます（例: `{ "tag": "NOTE", "color": "#00BFFF", "bold": true }`）。配列の順序がマッチの優先度になり、`TODO` のような語タグはサイドバーにも表示されます。Markdown ファイル（`*.md`, `*.mdx`）は既定でハイライト・スキャンの対象外です。

### ブックマーク

| 操作                           | コマンド                                     | ショートカット     |
| ------------------------------ | -------------------------------------------- | ------------------ |
| ブックマークの追加/削除        | `Inline Markers: Toggle Bookmark`            | `Ctrl+Alt+K`       |
| 次のブックマークへ移動         | `Inline Markers: Next Bookmark`              | `Ctrl+Alt+L`       |
| 前のブックマークへ移動         | `Inline Markers: Previous Bookmark`          | `Ctrl+Alt+J`       |
| 現在のファイルのブックマーク削除 | `Inline Markers: Clear File Bookmarks`       | `Ctrl+Alt+Shift+K` |
| すべてのブックマークを削除     | `Inline Markers: Clear All Bookmarks`        | なし               |

- エディタの右クリックメニューからもトグルできます。
- ブックマークした行ではガーターの診断アイコンは表示されず、ブックマークアイコンが優先されます（診断メッセージは行末に表示されます）。
- コマンドはコマンドパレット（`Ctrl+Shift+P`）から `Inline Markers` で検索して実行できます。

### Markers サイドバー

アクティビティバーの Inline Markers アイコンから開きます。

- **Bookmarks**: ファイルごとにまとめて表示します。各項目の `×` で個別削除、ファイル項目の操作でそのファイルのブックマークを一括削除できます。
- **TODO / FIXME**: ワークスペース内のコメントタグを検索して表示します。
- サイドバーが表示されている間だけ更新されます。非表示中の変更は、次に開いたときに再スキャンされます。
- タイトルバーの更新ボタン（`Inline Markers: Refresh`）で手動再スキャンできます。

### 診断表示 (ガーター & インライン)

TypeScript や ESLint などの言語サーバーから報告される問題を以下のように表示します：

- **ガーターアイコン**: 行番号のすぐ横に色付きのアイコンが表示されます。
  - 🔴 エラー, 🟡 警告, 🔵 情報, ⚪ ヒント
- **インラインメッセージ**: エラー内容が該当行の末尾に背景色付きで表示されます。波線の上にマウスを乗せなくても、コードを読みながら瞬時にエラー内容を把握できます。
- 同じ行に複数の診断がある場合は、`collapseMode` で全件を ` / ` 区切りで連結（`concat`）するか、最も重大なもののみ表示（`highest`）するかを選べます。

## 設定

VS Code の設定画面 (`Ctrl+,`) から、表示のカスタマイズが可能です：

| 設定                                         | 既定値      | 説明                                                                                                                                |
| -------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `inline-markers.gutter.enabled`              | `true`      | ガーターアイコンの有効/無効。                                                                                                       |
| `inline-markers.diagnosticLine.enabled`      | `true`      | インラインメッセージの有効/無効。                                                                                                   |
| `inline-markers.diagnosticLine.errorLabelBg` | `#d32f2f88` | エラーメッセージの背景色。                                                                                                          |
| `inline-markers.diagnosticLine.warnLabelBg`  | `#ff980088` | 警告メッセージの背景色。                                                                                                            |
| `inline-markers.diagnosticLine.errFontColor` | `#efefef`   | エラーメッセージの文字色。                                                                                                          |
| `inline-markers.diagnosticLine.warnFontColor` | `#000000`  | 警告メッセージの文字色。                                                                                                            |
| `inline-markers.diagnosticLine.maxLineLength` | `120`      | 診断メッセージの最大長。                                                                                                            |
| `inline-markers.diagnosticLine.collapseMode` | `concat`    | 同一行に複数の診断がある場合の表示方法。`concat`: すべてを ` / ` で連結、`highest`: 最も重大なもののみ。                            |
| `inline-markers.comments.tags`               | 上記5タグ   | ハイライトするコメントタグの定義。`{ tag, color, bold?, italic?, strikethrough?, underline? }` の配列で、配列順がマッチ優先度になります。語タグ（例: `TODO`）はサイドバーにも表示されます。 |
| `inline-markers.comments.exclude`            | `**/*.md`, `**/*.mdx` | コメントのハイライトとスキャンを無効化するファイルの glob パターン。                                                       |
| `inline-markers.comments.multilineComments`  | `true`      | ブロックコメント（`/* */`）と JSDoc（`/** */`）内のハイライトの有効/無効。                                                         |
