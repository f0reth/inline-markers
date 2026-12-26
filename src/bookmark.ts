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
  workspace,
} from "vscode";

import { createDebouncer } from "./debounce";
import { Bookmark } from "./types";
import { under } from "./uri";

const STORAGE_KEY = "inline-markers.bookmarks";

interface LinePosition {
  line: number;
  character: number;
}

// A multi-line change drops the bookmarks of the lines it replaces. Two lines at its edges
// survive: the start line when the change begins after its first column, and the end line when
// the change stops at its first column (it then moves to where the change ends).
// Likewise, inserting lines at the first column of a line pushes that line and its bookmark down.
export function applyShift(
  bookmarks: Bookmark[],
  changes: ReadonlyArray<{
    range: { start: LinePosition; end: LinePosition };
    text: string;
  }>,
): Bookmark[] {
  const sorted = changes.toSorted(
    (a, b) =>
      b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character,
  );
  let current = [...bookmarks];

  for (const change of sorted) {
    const startLine = change.range.start.line;
    const endLine = change.range.end.line;
    const addedLines = change.text.split("\n").length - 1;
    const delta = addedLines - (endLine - startLine);

    if (startLine < endLine) {
      const keepStart = change.range.start.character > 0;
      const keepEnd = change.range.end.character === 0;
      current = current.filter(
        (b) =>
          b.line < startLine ||
          b.line > endLine ||
          (keepStart && b.line === startLine) ||
          (keepEnd && b.line === endLine),
      );
    }

    if (delta !== 0) {
      const pushed =
        startLine === endLine &&
        change.range.start.character === 0 &&
        change.range.end.character === 0;
      const firstMoved = pushed ? startLine : startLine + 1;
      current = current.map((b) => (b.line >= firstMoved ? { ...b, line: b.line + delta } : b));
    }
  }

  // joining two bookmarked lines leaves both bookmarks on the same line
  const seen = new Set<number>();
  return current.filter((b) => !seen.has(b.line) && seen.add(b.line));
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

const DELETE_ACTION = "Delete Bookmark";

type BookmarkContext = Pick<ExtensionContext, "asAbsolutePath" | "workspaceState">;

export interface BookmarkDeps {
  // the editors whose gutter is redrawn after a mutation
  getEditors: () => readonly TextEditor[];
  // may return the chosen action, or a promise of it
  showWarning?: (message: string, ...actions: string[]) => unknown;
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
  let saveFailed = false;
  const showWarning =
    deps.showWarning ??
    ((message: string, ...actions: string[]) => window.showWarningMessage(message, ...actions));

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
  const pendingShiftUris = new Set<string>();
  const shiftNotifier = createDebouncer(() => {
    const uris = [...pendingShiftUris];
    pendingShiftUris.clear();
    for (const u of uris) _onDidChange.fire(u);
  }, 300);

  function scheduleShiftNotify(uriStr: string): void {
    pendingShiftUris.add(uriStr);
    shiftNotifier.schedule();
  }

  // Never rejects: the in-memory bookmarks stay in effect, and since every write holds all of
  // them, the next successful one makes up for a failure. Warns once per run of failures.
  function persist(): Promise<void> {
    const snapshot = bookmarks.slice();
    writeChain = writeChain
      .then(() => context.workspaceState.update(STORAGE_KEY, snapshot))
      .then(
        () => {
          saveFailed = false;
        },
        (error: unknown) => {
          if (saveFailed) return;
          saveFailed = true;
          const reason = error instanceof Error ? error.message : String(error);
          showWarning(
            `Inline Markers: bookmarks could not be saved and may be lost on restart (${reason}). Saving is retried on the next change.`,
          );
        },
      );
    return writeChain;
  }

  function updateDecorations(editor: TextEditor): void {
    const uriStr = editor.document.uri.toString();
    const opts: DecorationOptions[] = (index.get(uriStr) ?? []).map((b) => ({
      range: new Range(b.line, 0, b.line, 0),
    }));
    editor.setDecorations(gutterDeco, opts);
  }

  // uri: the only file affected, or undefined for all
  function redraw(uri?: string): void {
    for (const editor of deps.getEditors()) {
      if (uri === undefined || editor.document.uri.toString() === uri) updateDecorations(editor);
    }
  }

  // the display does not wait for the write, nor depend on its success
  async function commit(uri?: string): Promise<void> {
    rebuildIndex();
    redraw(uri);
    _onDidChange.fire(uri);
    await persist();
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

  // The bookmark of a file that cannot be opened is only deleted on request: the file may come back,
  // e.g. by switching branches.
  async function jump(bookmark: Bookmark): Promise<void> {
    const uri = Uri.parse(bookmark.uri);
    const position = new Position(bookmark.line, 0);
    try {
      await window.showTextDocument(uri, { selection: new Selection(position, position) });
    } catch {
      const action = await showWarning(
        `Inline Markers: could not open ${workspace.asRelativePath(uri)}. The file may have been deleted or moved.`,
        DELETE_ACTION,
      );
      if (action === DELETE_ACTION) await deleteBookmark(bookmark);
    }
  }

  // moves the bookmarks of a renamed file, or of every file below a renamed folder
  async function renameUri(oldUri: string, newUri: string): Promise<void> {
    if (!bookmarks.some((b) => under(b.uri, oldUri))) return;
    const seen = new Set<string>();
    bookmarks = bookmarks
      .map((b) => (under(b.uri, oldUri) ? { ...b, uri: newUri + b.uri.slice(oldUri.length) } : b))
      .filter((b) => {
        // the target may have had a bookmark on the same line (overwritten file)
        const key = `${b.line}:${b.uri}`;
        return !seen.has(key) && seen.add(key);
      });
    await commit();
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
    void jump(fileBookmarks.find((b) => (b.line - currentLine) * dir > 0) ?? fileBookmarks[0]);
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
    redraw(uriStr);
    scheduleShiftNotify(uriStr);
    await persist();
  }

  function dispose(): void {
    shiftNotifier.cancel();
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
    renameUri,
    jump,
    navigateNext: (editor: TextEditor) => navigate(editor, 1),
    navigatePrevious: (editor: TextEditor) => navigate(editor, -1),
    getBookmarkedLines,
    shiftBookmarks,
    dispose,
  };
}
