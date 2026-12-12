import {
  DecorationOptions,
  EventEmitter,
  ExtensionContext,
  Position,
  Range,
  Selection,
  TextDocumentChangeEvent,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  window,
} from "vscode";

import { Bookmark } from "./types";

const STORAGE_KEY = "inline-markers.bookmarks";

export function applyShift(
  bookmarks: Bookmark[],
  changes: ReadonlyArray<{
    range: { start: { line: number }; end: { line: number } };
    text: string;
  }>,
): Bookmark[] {
  const sorted = changes.toSorted((a, b) => b.range.start.line - a.range.start.line);
  let current = [...bookmarks];

  for (const change of sorted) {
    const startLine = change.range.start.line;
    const endLine = change.range.end.line;
    const addedLines = change.text.split("\n").length - 1;
    const delta = addedLines - (endLine - startLine);

    if (startLine < endLine) {
      current = current.filter((b) => b.line < startLine || b.line > endLine);
    }

    if (delta !== 0) {
      current = current.map((b) => (b.line > startLine ? { ...b, line: b.line + delta } : b));
    }
  }

  return current;
}

// applyShift preserves element order (map/filter only), so an index-wise line
// comparison is enough to detect whether any bookmark actually moved.
function sameLines(a: Bookmark[], b: Bookmark[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].line !== b[i].line) return false;
  }
  return true;
}

function jump(bookmark: Bookmark): void {
  void window.showTextDocument(Uri.parse(bookmark.uri), {
    selection: new Selection(new Position(bookmark.line, 0), new Position(bookmark.line, 0)),
  });
}

type BookmarkContext = Pick<ExtensionContext, "asAbsolutePath" | "workspaceState">;

export interface BookmarkDeps {
  // the editor whose gutter is redrawn after a mutation
  getActiveEditor: () => TextEditor | undefined;
}

export function createBookmarkManager(context: BookmarkContext, deps: BookmarkDeps) {
  // fires the uri whose bookmarks changed, or undefined when every file may be affected
  const _onDidChange = new EventEmitter<string | undefined>();
  const gutterDeco: TextEditorDecorationType = window.createTextEditorDecorationType({
    gutterIconPath: context.asAbsolutePath("images/bookmark.svg"),
    gutterIconSize: "80%",
  });

  // single in-memory source of truth, loaded once; storage is kept in sync via persist()
  let bookmarks: Bookmark[] = context.workspaceState.get<Bookmark[]>(STORAGE_KEY, []);
  const index = new Map<string, Bookmark[]>(); // uri -> its bookmarks (avoids full scans)
  // serializes workspaceState writes so rapid mutations can't interleave into a lost update
  let writeChain: Promise<void> = Promise.resolve();

  function rebuildIndex(): void {
    index.clear();
    for (const b of bookmarks) {
      const arr = index.get(b.uri);
      if (arr) arr.push(b);
      else index.set(b.uri, [b]);
    }
  }
  rebuildIndex();

  // shift-driven tree notifications are debounced so that a burst of edits
  // (e.g. holding Enter) collapses into a single refresh per uri
  let shiftNotifyTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingShiftUris = new Set<string>();

  function scheduleShiftNotify(uriStr: string): void {
    pendingShiftUris.add(uriStr);
    if (shiftNotifyTimer) clearTimeout(shiftNotifyTimer);
    shiftNotifyTimer = setTimeout(() => {
      shiftNotifyTimer = undefined;
      const uris = [...pendingShiftUris];
      pendingShiftUris.clear();
      for (const u of uris) _onDidChange.fire(u);
    }, 300);
  }

  function persist(): Promise<void> {
    const snapshot = bookmarks.slice();
    const next = writeChain.then(() => context.workspaceState.update(STORAGE_KEY, snapshot));
    // keep the chain progressing even if one write rejects, preserving write order
    writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function updateDecorations(editor: TextEditor | undefined): void {
    if (!editor) return;
    const uriStr = editor.document.uri.toString();
    const opts: DecorationOptions[] = (index.get(uriStr) ?? []).map((b) => ({
      range: new Range(b.line, 0, b.line, 0),
    }));
    editor.setDecorations(gutterDeco, opts);
  }

  async function commit(uri?: string): Promise<void> {
    rebuildIndex();
    await persist();
    updateDecorations(deps.getActiveEditor());
    _onDidChange.fire(uri);
  }

  function removeWhere(uriStr: string, line: number): void {
    bookmarks = bookmarks.filter((b) => !(b.uri === uriStr && b.line === line));
  }

  async function toggle(uriStr: string, line: number): Promise<void> {
    const existing = index.get(uriStr)?.some((b) => b.line === line) ?? false;
    if (existing) removeWhere(uriStr, line);
    else bookmarks = [...bookmarks, { uri: uriStr, line }];
    await commit(uriStr);
  }

  async function clearAll(): Promise<void> {
    bookmarks = [];
    await commit();
  }

  async function clearFile(uriStr: string): Promise<void> {
    bookmarks = bookmarks.filter((b) => b.uri !== uriStr);
    await commit(uriStr);
  }

  async function deleteBookmark(bookmark: Bookmark): Promise<void> {
    removeWhere(bookmark.uri, bookmark.line);
    await commit(bookmark.uri);
  }

  // dir 1: the nearest bookmark below the cursor, wrapping to the first; dir -1: the nearest
  // above it, wrapping to the last
  function navigate(editor: TextEditor, dir: 1 | -1): void {
    const fileBookmarks = (index.get(editor.document.uri.toString()) ?? []).toSorted(
      (a, b) => (a.line - b.line) * dir,
    );
    if (fileBookmarks.length === 0) {
      void window.showInformationMessage("No bookmarks in this file.");
      return;
    }
    const currentLine = editor.selection.active.line;
    jump(fileBookmarks.find((b) => (b.line - currentLine) * dir > 0) ?? fileBookmarks[0]);
  }

  function getBookmarkedLines(uri: Uri): Set<number> {
    return new Set((index.get(uri.toString()) ?? []).map((b) => b.line));
  }

  async function shiftBookmarks(uriStr: string, event: TextDocumentChangeEvent): Promise<void> {
    const fileBookmarks = index.get(uriStr);
    if (!fileBookmarks || fileBookmarks.length === 0) return;

    const shifted = applyShift(fileBookmarks, event.contentChanges);
    if (sameLines(fileBookmarks, shifted)) return; // nothing moved → skip persist/notify

    bookmarks = bookmarks.filter((b) => b.uri !== uriStr).concat(shifted);
    rebuildIndex();
    await persist();
    updateDecorations(deps.getActiveEditor());
    scheduleShiftNotify(uriStr);
  }

  function dispose(): void {
    if (shiftNotifyTimer) clearTimeout(shiftNotifyTimer);
    gutterDeco.dispose();
    _onDidChange.dispose();
  }

  return {
    onDidChange: _onDidChange.event,
    getBookmarks: () => bookmarks,
    // the index entry itself, not a copy: readonly keeps callers from mutating it
    getBookmarksForUri: (uri: string): readonly Bookmark[] => index.get(uri) ?? [],
    updateDecorations,
    toggle,
    clearAll,
    clearFile,
    deleteBookmark,
    jump,
    navigateNext: (editor: TextEditor) => navigate(editor, 1),
    navigatePrevious: (editor: TextEditor) => navigate(editor, -1),
    getBookmarkedLines,
    shiftBookmarks,
    dispose,
  };
}
