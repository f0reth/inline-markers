# AGENTS.md

Guide for coding agents working in this repository.

## Commands

```bash
pnpm run compile   # lint + esbuild bundle
pnpm run test      # compile, then run all tests in the VS Code Extension Development Host
pnpm run bench     # benchmarks
pnpm run watch     # esbuild + tsc type-check in parallel
pnpm run lint      # oxlint (type-aware, see .oxlintrc.json)
pnpm run fmt       # oxfmt
pnpm run package   # production build
```

Tests run via `@vscode/test-cli`. All `src/test/**/*.test.ts` compile to `dist/test/` and run together under the `test` label; running a single file requires editing `.vscode-test.mjs`.

## Architecture

VS Code extension. `src/extension.ts` is the entry point: it wires the subsystems and subscribes to VS Code events. `esbuild.js` bundles it to `dist/extension.js` (CJS, `vscode` external).

| File                             | Role                                                                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diagnostic-pipeline.ts`         | Debounced update pipeline (`scheduleUpdate`, `scheduleDiagnosticsUpdate`, `updateDiagnosticsOnly`) driving gutter, inline line, and comment decorations |
| `diagnostic-split.ts`            | Pure function splitting diagnostics into gutter (bookmarked lines suppressed) and inline targets                                                        |
| `gutter.ts`                      | Gutter icon decoration types per severity                                                                                                               |
| `diagnostic-line.ts`             | End-of-line diagnostic messages via `after` decorations; `updateSettings` recreates decorators                                                          |
| `comment-scanner.ts`             | Pure, vscode-independent tag comment scanner (`compileMatcher`, `scanText`, exclude globs)                                                              |
| `comments.ts`                    | `createBetterComments`: per-tag decorations on top of the scanner                                                                                       |
| `bookmark.ts`                    | Bookmarks persisted in `workspaceState`; `applyShift` (pure) adjusts lines on edits                                                                     |
| `markers-tree.ts`                | Sidebar view (`inline-markers.markers`): Bookmarks and TODO/FIXME sections, lazily refreshed only while visible                                         |
| `configurations.ts` / `types.ts` | Default tags/excludes and shared types                                                                                                                  |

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
