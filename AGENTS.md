# AGENTS.md

Guide for coding agents working in this repository.

## Commands

```bash
pnpm run compile   # lint + esbuild bundle
pnpm run test      # compile, then run all tests in the VS Code Extension Development Host
pnpm run bench     # benchmarks (activation, Extension Host benches, then scanText in plain Node)
pnpm run bench:scanner  # scanText benchmark only (plain Node, no VS Code)
pnpm run watch     # esbuild + tsc type-check in parallel
pnpm run lint      # oxlint (type-aware, see .oxlintrc.json)
pnpm run fmt       # oxfmt
pnpm run package   # production build
```

Tests run via `@vscode/test-cli`. All `src/test/**/*.test.ts` compile to `dist/test/` and run together under the `test` label; running a single file requires editing `.vscode-test.mjs`.

Benchmarks live in `src/test/bench/`. The `bench` label runs in a host whose development extension is an empty stub (`src/test/bench/stub-extension`), so inline-markers itself is not loaded and its event handlers cannot run during measurement; each bench creates and measures its own instances. Only `bench-activation` loads the real extension. `node esbuild.js --bench` also generates the workspace the markers-tree bench scans (`dist/test/bench/workspace`).

## Architecture

VS Code extension. `src/extension.ts` is the entry point: it wires the subsystems and subscribes to VS Code events. `esbuild.js` bundles it to `dist/extension.js` (CJS, `vscode` external).

| File                             | Role                                                                                                                                                                                                                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diagnostic-pipeline.ts`         | Debounced update pipeline (`scheduleUpdate`, `scheduleDiagnosticsUpdate`, `updateDiagnosticsOnly`) driving gutter, inline line, and comment decorations of every visible editor                                                                                                         |
| `diagnostic-split.ts`            | Pure function splitting diagnostics into gutter (bookmarked lines suppressed) and inline targets                                                                                                                                                                                        |
| `diagnostic-tracker.ts`          | `createDiagnosticTracker`: moves the reported diagnostic ranges along with edits until the source reports again (`createRangeShifter` is pure). `applyEdit` must run on every text change, before anything is drawn                                                                     |
| `decoration-setter.ts`           | `createDecorationSetter`: `setDecorations` wrapper that skips resending unchanged non-empty decorations (tracked per editor, decoration type and document version). `hoverMessage` is plain text, escaped when sent. Arrays passed to it must not be mutated afterwards                 |
| `gutter.ts`                      | Gutter icon decoration types, exposed as `bySeverity` (`DiagnosticSeverity` → decoration type)                                                                                                                                                                                          |
| `diagnostic-line.ts`             | End-of-line diagnostic messages via `after` decorations; `updateSettings` recreates decorators                                                                                                                                                                                          |
| `comment-scanner.ts`             | Pure, vscode-independent tag comment scanner (`compileMatcher`, `scanText`, exclude globs: `isPathExcluded` also matches parent folders). Text kept from a scan must go through `detach`, or it keeps the whole source text alive                                                       |
| `comment-config.ts`              | `readCommentScanConfig`: reads `inline-markers.comments.*` and compiles it into the `CommentScanConfig` shared by `comments.ts` and `markers-tree.ts`                                                                                                                                   |
| `document-scan.ts`               | `scanDocument`: `scanText` for open documents, cached per document instance, version and config object; shared by `comments.ts` and `markers-tree.ts`. Results must not be mutated                                                                                                      |
| `comments.ts`                    | `createBetterComments`: per-tag decorations on top of the scanner; `getScanConfig` exposes the compiled config                                                                                                                                                                          |
| `bookmark.ts`                    | Bookmarks persisted in `workspaceState`; `applyShift` (pure) adjusts lines on edits. The display is updated before the write, whose failure only warns                                                                                                                                  |
| `text-change-handler.ts`         | `onDidChangeTextDocument` handler: immediate inline re-show on single-line edits, `scheduleUpdate`, bookmark shift                                                                                                                                                                      |
| `markers-tree.ts`                | Sidebar view (`inline-markers.markers`): Bookmarks and TODO/FIXME sections, lazily refreshed only while visible (refreshes while hidden mark it dirty for a full rescan on the next show). Takes its data through a deps object (`getBookmarks`, `getBookmarksForUri`, `getScanConfig`) |
| `uri.ts`                         | `under`: whether a uri string is a given uri or lies below it (`createUnderAny`: the same for many uris at once); shared by `bookmark.ts` and `markers-tree.ts`                                                                                                                         |
| `debounce.ts`                    | `createDebouncer(fn, ms)` → `{ schedule, cancel }`, shared by the pipeline timers and the bookmark shift notification                                                                                                                                                                   |
| `configurations.ts` / `types.ts` | Default values and shared types. Both stay vscode-independent: `src/test/bench/scanner-runner.ts` imports `configurations.ts` in plain Node                                                                                                                                             |

## Coding Rules

### No `class`

Do not use `class`. Manage state with closures and object literals (factory functions).

```typescript
// Bad
class Foo {
  constructor(private bar: string) {}
  getBar() {
    return this.bar;
  }
}

// Good
function createFoo(bar: string) {
  return { getBar: () => bar };
}
```

**Exception:** only when a VS Code API or library requires inheritance and nothing else can reproduce the type or behavior.

- Implementing an interface such as `TreeDataProvider` is not an exception; use an object literal.
- Extend `TreeItem` and similar with `Object.assign(new TreeItem(...), { ... })` (see `src/markers-tree.ts`).
