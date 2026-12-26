# Change Log

## [1.1.0] - 2026-12-26

### Changed

- `#` と `--` のコメントは、行頭・空白・`;` の直後にあり、かつ後ろに空白がある場合だけ検出するようにしました。`#TODO`、`--TODO`、`#! 注意`、`x=1# TODO` は検出されなくなります。
- `:` の直後の `//` は URL とみなし、`case 1:// TODO` のような書き方は検出しないようにしました。
- 閉じていない `[` を含む除外パターンは、不正なパターンとして無視するようにしました。
- `要確認` のような日本語などのタグも語タグとして扱い、直後のコロン（全角も可）に対応し、サイドバーに表示するようにしました。
- 5 MB を超えるファイルは、開いている場合を除いてサイドバーのコメント走査の対象外にしました。

### Fixed

- **空のタグ設定によるフリーズ**: `inline-markers.comments.tags` が空、または空文字列のタグを含む場合に、ブロックコメントの解析が終了しない問題を修正しました。
- **行削除時のブックマーク消失**: 直前の行の削除や行の結合で、内容が残っている行のブックマークまで消える問題を修正しました。
- **リネーム時のブックマーク追従**: ファイルやフォルダーの名前を変更・移動すると、ブックマークが旧パスに残る問題を修正しました。
- **不正な除外パターン**: 波括弧が閉じていないパターンがあると起動に失敗する問題を修正しました。不正なパターンは警告を表示して無視します。
- **起動直後のブックマーク表示**: 起動時に開いているファイルのブックマークアイコンが表示されない問題を修正しました。
- **コメントタグの誤検出**: 同じ行で閉じる文字列リテラル内のタグ（文字列内の `/*` から始まるものを含む）と、JSDoc の行頭の `*` を検出しないようにしました。
- **コメントタグの範囲**: 本文のないタグが次の行を取り込む問題と、ブロックコメントの後のコードまでハイライトされる問題を修正しました。
- **`multilineComments` の無効化**: 無効にしても、複数行ブロックコメントの開始行のタグや、内部の `// TODO` のようなタグが検出される問題を修正しました。
- **CRLF での `!` タグ**: 行末の `!` タグが CRLF のファイルで検出されない問題を修正しました。
- **サイドバーへの混入**: ワークスペース外のファイルを保存・移動すると、コメント一覧に加わる問題を修正しました。
- **Delete Bookmark コマンド**: サイドバー専用のためコマンドパレットに表示しないようにし、引数なしの実行でエラーにならないようにしました。
- **行頭での改行とブックマーク**: 行頭に改行や行を挿入したとき、ブックマークが元のコードに追従するようにしました。
- **ブックマークの保存失敗**: 保存に失敗しても表示を更新し、警告を表示するようにしました。次の変更時に保存し直します。
- **分割エディタ**: アクティブでない側のエディタでも、診断・コメントタグ・ブックマークの表示を更新するようにしました。
- **カスタムタグ**: `C++` や `TODO!` のように記号で終わるタグが、直後に空白があると一致しない問題を修正しました。
- **編集中の診断の位置**: 改行や行の削除をすると、診断が更新されるまでメッセージとガターアイコンが別の行に表示される問題を修正しました。
- **複数行の診断メッセージ**: 最初の 1 行しか表示されず、`concat` で連結した後続の診断も消える問題を修正しました。
- **`files.exclude` の `when` 条件**: `when` 付きのパターンに一致するファイルが、条件に関係なくサイドバーのコメント一覧から除外される問題を修正しました。
- **ワークスペース外のブックマーク**: ファイルを閉じると、サイドバーの行の内容が `(unavailable)` になる問題を修正しました。
- **コードや URL の誤検出**: `i-- * 2`、`this.#todo`、CSS の `#todo` や `var(--todo-color)`、引用符のない `https://todo.example.com` や `url(//todo.example.com)` などをコメントタグとして検出しないようにしました。
- **JSX などの複数行コメント**: `{/*` や `foo(/*` のように、記号の直後から始まる複数行コメント内のタグが検出されない問題を修正しました。
- **行末コメント内の `/*`**: `foo(); // src /* files` や `-- docs /*` のようなコメントがあると、次の `*/` までがブロックコメントとして扱われる問題を修正しました。
- **除外パターン**: `**/generated` のようにフォルダーに一致するパターンや `**/*.[ch]` のような文字クラスが、エディタのハイライトには効かない問題を修正しました。
- **開けないブックマーク**: 削除済みのファイルなど、開けないブックマークへ移動しようとすると警告を表示し、そこからブックマークを削除できるようにしました。
- **不正な設定値**: `inline-markers.comments.tags` や `inline-markers.comments.exclude` が配列でない場合は、警告を表示して既定値を使うようにしました。
- **ホバー表示**: コメントタグのホバーを Markdown として解釈せず、書かれたとおりに表示するようにしました。
- **診断ホバーの重複**: VS Code 標準のホバーと同じ診断メッセージが 2 回表示される問題を修正しました。
- **走査エラー後の更新**: ファイル検索に失敗するとサイドバーの自動更新が止まる問題を修正しました。

### Performance

- **メモリ使用量の削減**: コメントやブックマーク行のテキストが、元のファイル全文をメモリに残し続けないようにしました。
- **サイドバーの走査**: タグの単語を含まないファイルの解析を省き、走査を高速化しました。
- **長い空白の走査**: コメント内に長い空白が続くと、処理時間が長さの 2 乗で増える問題を修正しました。

## [1.0.0] - 2026-12-12

### Added

- **拡張機能アイコン**: Marketplace 用のアイコンを追加しました。

### Fixed

- **除外グロブのパス照合**: `inline-markers.comments.exclude` をワークスペース相対パスに対して照合するよう修正しました。
- **非表示中のマーカーツリー更新**: サイドバーが非表示の間に更新が要求された場合、次に表示した時に再スキャンされるよう修正しました。

### Performance

- **起動時の重複スキャンを削除**: 拡張機能の起動時にコメントスキャンが二重に実行されていた問題を解消しました。

### Changed

- 内部リファクタリング（デバウンサーの共通化、ガターデコレーションの重大度キー化、スキャン設定の共有など）。
- README を日本語のみに統一し、ブックマーク・サイドバー・全設定項目を記載しました。

## [0.1.2] - 2026-06-02

### Fixed

- **ブックマーク変更時のガターアイコン即時更新**: ブックマークをトグル・削除・全削除した際に、診断ガターアイコンの抑制状態が次の診断更新まで古いままになっていた問題を修正しました。変更が即座に反映されるようになります。
- **行シフト後のマーカーツリー自動更新**: テキスト編集によりブックマークの行番号がずれた場合、サイドバーのマーカーツリーが自動的に（約300ms後に）更新されるようになりました。以前はファイル保存やブックマーク操作まで古い行番号が表示されたままでした。
- **git diff ビューでのコメントタグ重複表示の修正**: 同じファイルを git diff ビューと通常ビューで同時に開いた場合、キャッシュのスキームが衝突してコメントタグが誤って表示されることがあった問題を修正しました。
- **シンボルタグのデコレーション位置ずれの修正**: `!`、`?`、`*` などのシンボルタグが `// * * note` のようにプレフィックスに同じ文字を含む場合、タグのハイライト範囲が数列分ずれて表示されていた問題を修正しました。

## [0.1.1] - 2026-06-02

### Fixed

- **インライン診断のちらつき解消**: タイピング中にインライン診断メッセージが一瞬消えて再表示される問題を修正しました。キー入力と同じフレームで行末位置に再固定されるため、ちらつきがなくなります。
- **インライン診断の位置ずれ修正**: 複数行編集後も診断メッセージが正しい行末に表示されるよう、描画時に現在の行末位置から再計算するようになりました。
- **起動時クラッシュの修正**: 複数行を削除した直後などに存在しなくなった行番号を参照する診断情報がある場合、拡張機能の起動が失敗していた問題を修正しました。

## [0.1.0] - 2026-05-30

### Changed

- **BREAKING: comment tag configuration redesigned.** The per-tag keys
  (`inline-markers.comments.todo.*`, `fixme.*`, `important.*`, `question.*`,
  `highlight.*`) are removed in favor of a single `inline-markers.comments.tags`
  array. Each entry is `{ tag, color, bold?, italic?, strikethrough?, underline? }`
  and array order defines match priority. Old customizations must be migrated.
- **BREAKING: file exclusion is now glob-based.** `inline-markers.comments.excludeLanguages`
  (language IDs) is replaced by `inline-markers.comments.exclude` (glob patterns,
  default `["**/*.md", "**/*.mdx"]`).

### Added

- **User-defined comment tags**: any token can be highlighted, not just the built-in
  five. Word tags (e.g. `TODO`, `FIXME`) also appear in the Markers sidebar.

### Performance

- **Single-pass comment scanner**: parsing was rewritten as one `vscode`-independent
  scanner that runs a single alternation regex per layer and derives positions from a
  prebuilt line index instead of `TextDocument.positionAt`. `analyzeDocument` is roughly
  2x faster on 100/1000/10000-line documents.
- **Lighter sidebar scanning**: the Markers tree scans via `workspace.fs` (raw bytes) or
  already-open documents with bounded parallelism, instead of opening each document (and
  its language server) just to scan it.

### Removed

- **Comment-tag gutter icons**: comment decorations no longer carry a gutter icon, since
  there is no sensible default icon for arbitrary user-defined tags. Diagnostic gutter
  icons (error/warning/info/hint) are unaffected.

### Internal

- In-memory bookmark cache with a per-file index and serialized persistence.
- Comment/diagnostic-line cache release on document close, delete, and rename.

## [0.0.8] - 2026-05-29

### Added

- **Inline comment support**: Comment tags (e.g. `TODO`, `FIXME`) are now recognized in inline comments — code like `const x = 1; // TODO: fix` is now highlighted correctly.
- **Block/JSDoc comment support**: Tags inside `/* ... */` and `/** ... */` block comments are now highlighted. Enable or disable via the `inline-markers.comments.multilineComments` setting.

### Fixed

- **Tag highlight range**: Decorations now span from the comment delimiter to the end of the matched tag, instead of covering the entire line.
- **Single-line patterns crossing newlines**: Tag patterns no longer accidentally match across line boundaries.
- **IMPORTANT tag at end of line**: The `!` pattern now correctly matches when it appears at the very end of a line (before a newline character).

## [0.0.7] - 2026-05-29

### Fixed

- **Inline diagnostic flicker**: Inline diagnostic messages no longer flicker while typing. Previously, the message would briefly disappear and reappear before the 200ms debounce updated the decoration.

### Internal

- **Debug launch fix**: Added a one-shot `compile` build task so that pressing F5 to launch the extension in debug mode works without a running watch task.

## [0.0.6] - 2026-05-25

### Performance

- **Hot path optimization**: Reuse `Map` and array objects across calls to reduce GC pressure.
- **analyzeDocument signature**: Accept `TextDocument` directly instead of extracting text, avoiding unnecessary string allocation.

### Fixed

- **Array reset**: Replace `arr.length = 0` with fresh array assignments in `showLineDecoratorForDocument` to avoid mutation side effects.

### Internal

- Add `TagMatch` type alias and tighten null assertions in `comments.ts`.
- Tighten null assertions in `diagnostic-line.ts`.
- Replace `forEach` with `for-of` in `gutter.ts`.
- Add inline comments for regex patterns and constants.

## [0.0.5] - 2026-05-24

### Added

- **Performance benchmark suite**: Benchmarks for comments `analyzeDocument`, gutter `setDecorations`, diagnostic-line, all-features integration, and extension activation time.

### Performance

- **Comments module**: Cache `activeKeys` and use regex index for `tagRange` to reduce redundant lookups.

### Fixed

- **Diagnostic-line**: Remove double disposal and simplify `categorizedOpts` initialization.
- **Type safety**: Replace unsafe type assertion with explicit object literal.

### Internal

- Simplify `updateSettingsAndRecreate` with loop and consolidate gutter update logic.
- Remove unused `HasValue` interface and `showLine` field.
- Unify gutter `setDecorations` with severity pair loop.

## [0.0.4] - 2026-05-24

### Fixed

- **Single-char tag false positives**: Added lookahead `(?=\s|$)` to `!`, `?`, and `*` comment patterns so they no longer match when immediately followed by non-whitespace (e.g., glob patterns like `*.ts` or `!important`).

## [0.0.3] - 2026-05-24

### Fixed

- **Diagnostic inline message position**: Diagnostic decorations are now always placed at the end of the line (`lineAt().range.end`) instead of at the start of the diagnostic range.

## [0.0.2] - 2026-05-24

### Added

- **excludeLanguages config**: New `inline-markers.comments.excludeLanguages` setting to disable comment tag highlighting per language. Defaults to `["markdown", "mdx"]`.

### Fixed

- **Comment pattern anchoring**: Added line-start anchor to comment regex patterns to prevent false matches inside string literals. Note: inline HTML comments (e.g., `<!-- TODO: ... -->` mid-line) are no longer matched, which aligns with the intended behavior.

## [0.0.1] - 2026-04-29

### Added

- Initial release of **Inline Markers**.
- **Custom Comment Highlights**: Support for single-line and multi-line comment tags including `TODO`, `FIXME`, `!`, `?`, and `*`.
- **Diagnostic Gutter Icons**: Real-time visual indicators for errors, warnings, info, and hints in the editor gutter.
- **Inline Diagnostic Messages**: Display of diagnostic messages directly at the end of the code lines for better visibility.
- **Configurable Settings**: Extensive customization options for colors, visibility, and behavior via VS Code settings.
