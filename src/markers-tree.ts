import { readFile, stat } from "node:fs";
import { posix } from "node:path";
import { promisify } from "node:util";

import {
  Event,
  EventEmitter,
  FileType,
  RelativePattern,
  Position,
  Range,
  TextDocument,
  ThemeColor,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  Uri,
  workspace,
} from "vscode";

import { CommentScanConfig } from "./comment-config";
import {
  compileGlobs,
  detach,
  isExcluded,
  isPathExcluded,
  ScanMatch,
  scanText,
} from "./comment-scanner";
import { scanDocument } from "./document-scan";
import { Bookmark } from "./types";
import { createUnderAny, under } from "./uri";

// A scanned word-tag comment, reduced to what the tree needs (the tag token drives the icon).
export interface CommentEntry {
  tag: string;
  message: string;
  line: number;
}

// shared by the items: they are immutable
const WARNING_ICON = new ThemeIcon("warning", new ThemeColor("list.warningForeground"));
const CHECK_ICON = new ThemeIcon("check-circle");
const BOOKMARK_ICON = new ThemeIcon("bookmark");

export type SectionTreeItem = TreeItem & {
  readonly kind: "section";
  readonly sectionId: "bookmarks" | "comments";
};
export function createSectionTreeItem(
  label: string,
  sectionId: "bookmarks" | "comments",
): SectionTreeItem {
  return Object.assign(new TreeItem(label, TreeItemCollapsibleState.Expanded), {
    kind: "section" as const,
    sectionId,
  });
}

export type PlaceholderTreeItem = TreeItem & {
  readonly kind: "placeholder";
};
export function createPlaceholderTreeItem(label: string): PlaceholderTreeItem {
  return Object.assign(new TreeItem(label, TreeItemCollapsibleState.None), {
    kind: "placeholder" as const,
  });
}

export type MarkerFileTreeItem = TreeItem & {
  readonly kind: "markerFile";
  readonly fileUri: string;
  readonly sectionId: "bookmarks" | "comments";
};
export function createMarkerFileTreeItem(
  uri: string,
  label: string,
  sectionId: "bookmarks" | "comments",
): MarkerFileTreeItem {
  const item = Object.assign(new TreeItem(label, TreeItemCollapsibleState.Expanded), {
    kind: "markerFile" as const,
    fileUri: uri,
    sectionId,
  });
  item.contextValue = sectionId === "bookmarks" ? "bookmarkFile" : "commentFile";
  const target = Uri.parse(uri);
  item.resourceUri = target;
  item.iconPath = ThemeIcon.File;
  item.command = {
    command: "vscode.open",
    title: "Open File",
    arguments: [target],
  };
  return item;
}

export type BookmarkItemTreeItem = TreeItem & {
  readonly kind: "bookmarkItem";
  readonly bookmark: Bookmark;
};
export function createBookmarkItemTreeItem(
  bookmark: Bookmark,
  label: string,
): BookmarkItemTreeItem {
  const item = Object.assign(new TreeItem(label, TreeItemCollapsibleState.None), {
    kind: "bookmarkItem" as const,
    bookmark,
  });
  item.contextValue = "bookmarkItem";
  item.iconPath = BOOKMARK_ICON;
  item.command = {
    command: "inline-markers.bookmark._jump",
    title: "Jump",
    arguments: [bookmark],
  };
  return item;
}

export type CommentItemTreeItem = TreeItem & {
  readonly kind: "commentItem";
};
export function createCommentItemTreeItem(
  entry: CommentEntry,
  uri: string | Uri, // a parsed Uri can be shared by the items of a file
  label: string,
): CommentItemTreeItem {
  const item = Object.assign(new TreeItem(label, TreeItemCollapsibleState.None), {
    kind: "commentItem" as const,
  });
  item.contextValue = "commentItem";
  const start = new Position(entry.line, 0);
  const upper = entry.tag.toUpperCase();
  if (upper.startsWith("FIX") || upper.startsWith("BUG")) {
    item.iconPath = WARNING_ICON;
  } else {
    item.iconPath = CHECK_ICON;
  }
  item.command = {
    command: "vscode.open",
    title: "Open",
    arguments: [
      typeof uri === "string" ? Uri.parse(uri) : uri,
      { selection: new Range(start, start) },
    ],
  };
  return item;
}

export type MarkersTreeNode =
  | SectionTreeItem
  | MarkerFileTreeItem
  | BookmarkItemTreeItem
  | CommentItemTreeItem
  | PlaceholderTreeItem;

export type MarkersTreeProvider = {
  onDidChangeTreeData: Event<undefined>;
  getTreeItem(element: MarkersTreeNode): TreeItem;
  getChildren(element?: MarkersTreeNode): MarkersTreeNode[];
  setVisible(v: boolean): void;
  refreshBookmarks(uri?: string): void;
  refreshComments(uri: string): void;
  refreshCreated(uri: string): void;
  documentOpened(uri: string): void;
  documentClosed(uri: string, watched: boolean): void;
  removeComment(uri: string): void;
  refreshAll(): Promise<void>;
};

export interface MarkersTreeDeps {
  getBookmarks: () => Bookmark[];
  // the bookmarks of one file, from the bookmark manager's per-uri index
  getBookmarksForUri: (uri: string) => readonly Bookmark[];
  // the compiled inline-markers.comments.* config (shared with the comment decorations)
  getScanConfig: () => CommentScanConfig;
  findFiles?: typeof workspace.findFiles;
  // undefined when the file is unreadable or not text, null when it is larger than maxBytes
  readText?: (uri: Uri, maxBytes?: number) => Promise<string | undefined | null>;
}

function _getTreeItem(element: MarkersTreeNode): TreeItem {
  return element;
}

// the file name shown for a file node
function fileLabel(uri: string): string {
  return Uri.parse(uri).fsPath.split(/[\\/]/).at(-1) ?? uri;
}

// The callback readFile, promisified: this is the variant whose speed was measured, not fs.promises.
const readLocalFile = promisify(readFile);
const statLocalFile = promisify(stat);

// Closed files above this size are not scanned for comments: up to SCAN_CONCURRENCY files are
// held in memory at once. Hand-written source stays far below it.
const MAX_SCAN_BYTES = 5 * 1024 * 1024;

// fatal: invalid UTF-8 (binary, Office files, etc.) throws, and the file is then skipped
const utf8 = new TextDecoder("utf-8", { fatal: true });

async function readFileText(uri: Uri, maxBytes?: number): Promise<string | undefined | null> {
  try {
    if (maxBytes !== undefined) {
      const { size } =
        uri.scheme === "file" ? await statLocalFile(uri.fsPath) : await workspace.fs.stat(uri);
      if (size > maxBytes) return null;
    }
    // Local files bypass workspace.fs and its overhead; other schemes need their provider.
    const bytes =
      uri.scheme === "file" ? await readLocalFile(uri.fsPath) : await workspace.fs.readFile(uri);
    if (bytes.length >= 2) {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
    }
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
}

// Whether the saved file of an open document may exceed MAX_SCAN_BYTES. Its encoding is not known
// here, so this assumes the most bytes per UTF-16 unit (3, in UTF-8); the scan after closing
// checks the actual size.
function mayExceedScanLimit(doc: TextDocument) {
  return doc.offsetAt(new Position(doc.lineCount, 0)) * 3 > MAX_SCAN_BYTES;
}

// max number of files scanned concurrently during a full refresh
const SCAN_CONCURRENCY = 24;

// A pattern set to { "when": "$(basename).ts" }: it only excludes a file that has such a sibling.
interface ConditionalExclude {
  res: RegExp[];
  when: string;
}

function readPatterns(section: string, key: string) {
  const settings = workspace.getConfiguration(section, null).get<Record<string, unknown>>(key, {});
  const conditional: ConditionalExclude[] = [];
  for (const [pattern, value] of Object.entries(settings)) {
    if (typeof value !== "object" || value === null || !("when" in value)) continue;
    if (typeof value.when !== "string") continue;
    conditional.push({ res: compileGlobs([pattern]).res, when: value.when });
  }
  // one invalid pattern would break the whole scan (they are joined into a single glob)
  const always = compileGlobs(Object.keys(settings).filter((p) => settings[p] === true));
  return { ...always, conditional };
}

async function exists(uri: Uri) {
  try {
    await workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

// the name of the sibling that excludes the file called name
function siblingName(name: string, when: string) {
  const stem = name.slice(0, name.length - posix.extname(name).length);
  return when.replace("$(basename)", () => stem);
}

async function hasExcludingSibling(uri: Uri, path: string, conditional: ConditionalExclude[]) {
  for (const { res, when } of conditional) {
    if (!isExcluded(path, res)) continue;
    const sibling = siblingName(posix.basename(uri.path), when);
    if (await exists(Uri.joinPath(uri, "..", sibling))) return true;
  }
  return false;
}

function relativePath(uri: Uri) {
  return workspace.asRelativePath(uri, false).replaceAll("\\", "/");
}

// The files whose conditional exclusion may have changed because the given ones came or went.
async function findDependents(uris: readonly string[], conditional: ConditionalExclude[]) {
  // each folder is listed once, however many of its files changed (e.g. by switching branches)
  const folders = new Map<string, { folder: Uri; names: Set<string> }>();
  for (const uri of uris) {
    const target = Uri.parse(uri);
    const folder = Uri.joinPath(target, "..");
    const key = folder.toString();
    let entry = folders.get(key);
    if (!entry) folders.set(key, (entry = { folder, names: new Set() }));
    // case is ignored as some file systems do; at worst a file is rescanned needlessly
    entry.names.add(posix.basename(target.path).toLowerCase());
  }
  const dependents: Uri[] = [];
  for (const { folder, names } of folders.values()) {
    let entries: [string, FileType][];
    try {
      entries = await workspace.fs.readDirectory(folder);
    } catch {
      continue; // the folder is gone, and its files with it
    }
    for (const [name, type] of entries) {
      if (type & FileType.Directory) continue;
      const matching = conditional.filter(({ when }) =>
        names.has(siblingName(name, when).toLowerCase()),
      );
      if (matching.length === 0) continue;
      const file = Uri.joinPath(folder, name);
      const path = relativePath(file);
      if (matching.some(({ res }) => isExcluded(path, res))) dependents.push(file);
    }
  }
  return dependents;
}

export function createMarkersTreeProvider(deps: MarkersTreeDeps): MarkersTreeProvider {
  const { getBookmarks, getBookmarksForUri, getScanConfig } = deps;
  const _onDidChangeTreeData = new EventEmitter<undefined>();
  const onDidChangeTreeData: Event<undefined> = _onDidChangeTreeData.event;
  const _fire = () => _onDidChangeTreeData.fire(undefined);
  const commentCache = new Map<string, CommentEntry[]>();
  const lineCache = new Map<string, Map<number, string>>();
  let _visible = false;
  const read = deps.readText ?? readFileText;
  let fullScan = true;
  let allBookmarks = true;
  const pendingBookmarks = new Set<string>();
  const changes = new Set<string>();
  const created = new Set<string>();
  const removed = new Set<string>();
  let running: Promise<void> | undefined;
  let excludeGlob: string | undefined;
  let excludes: RegExp[] = [];
  let conditionalExcludes: ConditionalExclude[] = [];
  let watcherExcludes: RegExp[] = [];
  let unwatched = false;
  // files scanned from an open document whose result may not hold once it is closed: it had
  // unsaved edits, or the file is too large to be scanned while closed
  const rescanOnClose = new Set<string>();
  // closed files skipped because of their size, scanned once they are opened
  const tooLarge = new Set<string>();

  function _toEntries(matches: readonly ScanMatch[], cfg: CommentScanConfig): CommentEntry[] {
    const entries: CommentEntry[] = [];
    for (const m of matches) {
      if (!cfg.matcher.isWord[m.tagIndex]) continue; // tree lists word tags only (TODO/FIXME)
      entries.push({
        tag: cfg.matcher.tags[m.tagIndex].tag,
        message: m.message,
        line: m.range.startLine,
      });
    }
    return entries;
  }

  // source: the open document or the text already read for this file, if any
  async function _loadBookmarkUri(uri: string, source?: TextDocument | string): Promise<void> {
    const bookmarks = getBookmarksForUri(uri);
    if (bookmarks.length === 0) {
      lineCache.delete(uri);
      return;
    }
    source ??=
      workspace.textDocuments.find((doc) => doc.uri.toString() === uri) ??
      (await read(Uri.parse(uri))) ??
      undefined;
    if (source === undefined) {
      lineCache.delete(uri);
      return;
    }
    const lineMap = new Map<number, string>();
    if (typeof source === "string") {
      const wanted = new Set(bookmarks.map((b) => b.line));
      let start = 0;
      for (let line = 0; lineMap.size < wanted.size; line++) {
        const end = source.indexOf("\n", start);
        // trim also drops the \r of a CRLF
        if (wanted.has(line))
          lineMap.set(line, detach(source.slice(start, end < 0 ? undefined : end).trim()));
        if (end < 0) break;
        start = end + 1;
      }
    } else {
      // Only the bookmarked lines are fetched, not the whole text.
      for (const { line } of bookmarks) {
        if (line >= 0 && line < source.lineCount)
          lineMap.set(line, detach(source.lineAt(line).text.trim()));
      }
    }
    lineCache.set(uri, lineMap);
  }

  async function _scanFileInto(
    uri: string, // the cache key: target.toString()
    target: Uri,
    cfg: CommentScanConfig,
    bookmarkUris: Set<string>,
    open?: TextDocument,
  ): Promise<void> {
    const path = relativePath(target);
    if (
      isPathExcluded(path, excludes) ||
      (await hasExcludingSibling(target, path, conditionalExcludes))
    ) {
      commentCache.delete(uri);
      return;
    }
    if (isPathExcluded(path, watcherExcludes)) unwatched = true;
    rescanOnClose.delete(uri);
    tooLarge.delete(uri);
    let source: TextDocument | string | undefined | null;
    if (open && !open.isClosed) {
      source = open;
      if (open.isDirty || mayExceedScanLimit(open)) rescanOnClose.add(uri);
    } else {
      source = await read(target, MAX_SCAN_BYTES);
    }
    if (source === undefined || source === null) {
      commentCache.delete(uri);
      if (source === null) {
        tooLarge.add(uri);
        // opened during the read, before documentOpened could know about it
        if (workspace.textDocuments.some((doc) => doc.uri.toString() === uri)) changes.add(uri);
      }
      return;
    }
    const matches =
      typeof source === "string"
        ? cfg.matcher.anyWord.test(source)
          ? scanText(source, cfg.matcher, cfg.multiline)
          : []
        : scanDocument(source, cfg);
    const entries = _toEntries(matches, cfg);
    if (entries.length > 0) commentCache.set(uri, entries);
    else commentCache.delete(uri);
    if (bookmarkUris.delete(uri)) await _loadBookmarkUri(uri, source);
  }

  async function collectCreated(uri: string, files: Map<string, Uri>) {
    const target = Uri.parse(uri);
    if (isPathExcluded(relativePath(target), excludes)) return;
    let type: FileType;
    try {
      ({ type } = await workspace.fs.stat(target));
    } catch {
      // The path may already have moved again.
      fullScan = true;
      return;
    }
    if (type & FileType.Directory) {
      const descendants = await workspace.findFiles(
        new RelativePattern(target, "**/*"),
        excludeGlob,
      );
      for (const file of descendants) files.set(file.toString(), file);
    } else {
      files.set(uri, target);
    }
  }

  async function update() {
    // Snapshot before the first await. Events during I/O belong to the next batch.
    const full = fullScan;
    const reloadBookmarks = full || allBookmarks;
    const bookmarkUris = new Set(
      reloadBookmarks ? getBookmarks().map((b) => b.uri) : pendingBookmarks,
    );
    if (reloadBookmarks) {
      // Keep the current line text on display until each file is reloaded below.
      for (const uri of lineCache.keys()) {
        if (!bookmarkUris.has(uri)) lineCache.delete(uri);
      }
    }
    const changed = [...changes];
    const additions = [...created];
    // files that came or went, which may exclude or reveal a sibling
    const siblings = conditionalExcludes.length > 0 ? [...created, ...removed] : [];
    fullScan = allBookmarks = false;
    pendingBookmarks.clear();
    changes.clear();
    created.clear();
    if (removed.size > 0) {
      // one pass over the caches however many files were deleted (e.g. by switching branches)
      const isRemoved = createUnderAny(removed);
      for (const cache of [tooLarge, rescanOnClose, commentCache, lineCache]) {
        for (const uri of cache.keys()) {
          if (isRemoved(uri)) cache.delete(uri);
        }
      }
    }
    removed.clear();

    if (full || changed.length || additions.length || siblings.length) {
      const cfg = getScanConfig();
      // keyed by the cache key; the Uri is passed on so that it is parsed at most once
      const files = new Map<string, Uri>();
      if (full) {
        const search = readPatterns("search", "exclude");
        const hidden = readPatterns("files", "exclude");
        const globs = [...cfg.excludeGlobs, ...search.valid, ...hidden.valid];
        excludeGlob = globs.length ? `{${globs.join(",")}}` : undefined;
        excludes = [...cfg.excludeRes, ...search.res, ...hidden.res];
        conditionalExcludes = [...search.conditional, ...hidden.conditional];
        watcherExcludes = readPatterns("files", "watcherExclude").res;
        unwatched = false;
        const found = await (deps.findFiles ?? workspace.findFiles)("**/*", excludeGlob);
        commentCache.clear();
        rescanOnClose.clear();
        tooLarge.clear();
        for (const file of found) files.set(file.toString(), file);
      } else {
        for (const uri of changed) files.set(uri, Uri.parse(uri));
        for (const uri of additions) await collectCreated(uri, files);
        for (const file of await findDependents(siblings, conditionalExcludes))
          files.set(file.toString(), file);
      }
      // Index open buffers once per batch, including unsaved edits.
      const open = new Map(workspace.textDocuments.map((doc) => [doc.uri.toString(), doc]));
      const uris = [...files];
      for (let i = 0; i < uris.length; i += SCAN_CONCURRENCY) {
        const chunk = uris.slice(i, i + SCAN_CONCURRENCY);
        await Promise.all(
          chunk.map(([uri, target]) =>
            _scanFileInto(uri, target, cfg, bookmarkUris, open.get(uri)),
          ),
        );
      }
    }
    // Only files without scan text (e.g. excluded files) still need a separate read.
    for (const uri of bookmarkUris) await _loadBookmarkUri(uri);
  }

  function pending() {
    return (
      fullScan ||
      allBookmarks ||
      pendingBookmarks.size ||
      changes.size ||
      created.size ||
      removed.size
    );
  }

  async function drain() {
    try {
      do {
        await update();
        if (!_visible) break;
      } while (pending());
    } catch (error) {
      fullScan = true;
      throw error;
    } finally {
      running = undefined;
    }
    _fire();
  }

  function flush() {
    if (_visible && !running) running = drain();
    return running;
  }

  // for events, which have no caller to report a failure to: the next one tries again
  function flushInBackground() {
    flush()?.catch((error: unknown) => {
      console.error("Inline Markers: updating the markers failed", error);
    });
  }

  // Whether a full scan is due, which makes a single update pointless. Starts it if it is not running
  // yet: after a failed scan, the next event is what tries again.
  function deferToFullScan() {
    if (!fullScan) return false;
    flushInBackground(); // clears fullScan when it starts the scan
    return true;
  }

  async function refreshAll(): Promise<void> {
    fullScan = true;
    if (_visible) await flush();
  }

  function setVisible(v: boolean): void {
    _visible = v;
    if (!v) return;
    if (unwatched) fullScan = true;
    if (pending()) flushInBackground();
    else if (!running) _fire();
  }

  function refreshBookmarks(uri?: string): void {
    if (deferToFullScan()) return;
    if (uri === undefined) allBookmarks = true;
    else pendingBookmarks.add(uri);
    flushInBackground();
  }

  function refreshComments(uri: string): void {
    if (deferToFullScan()) return;
    changes.add(uri);
    if (getBookmarksForUri(uri).length) pendingBookmarks.add(uri);
    flushInBackground();
  }

  function documentOpened(uri: string): void {
    if (tooLarge.delete(uri)) refreshComments(uri);
  }

  // watched: whether the file is in the workspace, so that the watcher reports its changes
  function documentClosed(uri: string, watched: boolean): void {
    if (rescanOnClose.delete(uri)) refreshComments(uri);
    // unsaved edits may have been dropped, and nothing else will report it
    else if (!watched && getBookmarksForUri(uri).length > 0) refreshBookmarks(uri);
  }

  function refreshCreated(uri: string): void {
    if (deferToFullScan()) return;
    created.add(uri);
    for (const bookmark of getBookmarks()) {
      if (under(bookmark.uri, uri)) pendingBookmarks.add(bookmark.uri);
    }
    flushInBackground();
  }

  function removeComment(uri: string): void {
    if (deferToFullScan()) return;
    for (const set of [changes, created, pendingBookmarks]) {
      for (const key of set) {
        if (under(key, uri)) set.delete(key);
      }
    }
    removed.add(uri);
    flushInBackground();
  }

  function _getBookmarkFiles(): MarkersTreeNode[] {
    const bookmarks = getBookmarks();
    if (bookmarks.length === 0) {
      return [createPlaceholderTreeItem("No bookmarks")];
    }
    const seen = new Set<string>();
    const fileItems: MarkerFileTreeItem[] = [];
    for (const b of bookmarks) {
      if (!seen.has(b.uri)) {
        seen.add(b.uri);
        fileItems.push(createMarkerFileTreeItem(b.uri, fileLabel(b.uri), "bookmarks"));
      }
    }
    fileItems.sort((a, b) => a.fileUri.localeCompare(b.fileUri));
    return fileItems;
  }

  function _getBookmarkItems(uri: string): MarkersTreeNode[] {
    const lineMap = lineCache.get(uri);
    const bookmarks = getBookmarksForUri(uri).toSorted((a, b) => a.line - b.line);
    return bookmarks.map((b) => {
      const lineText = lineMap?.get(b.line);
      const label =
        lineText != null ? `L${b.line + 1}: ${lineText}` : `L${b.line + 1}: (unavailable)`;
      return createBookmarkItemTreeItem(b, label);
    });
  }

  function _getCommentFiles(): MarkersTreeNode[] {
    const uris = [...commentCache.keys()].toSorted();
    if (uris.length === 0) {
      return [createPlaceholderTreeItem("No comments found")];
    }
    return uris.map((uri) => createMarkerFileTreeItem(uri, fileLabel(uri), "comments"));
  }

  function _getCommentItems(uri: string): MarkersTreeNode[] {
    const entries = commentCache.get(uri) ?? [];
    const target = Uri.parse(uri);
    return entries
      .toSorted((a, b) => a.line - b.line)
      .map((entry) =>
        createCommentItemTreeItem(entry, target, `L${entry.line + 1}: ${entry.message}`),
      );
  }

  function getChildren(element?: MarkersTreeNode): MarkersTreeNode[] {
    if (!element) {
      return [
        createSectionTreeItem("Bookmarks", "bookmarks"),
        createSectionTreeItem("Comments", "comments"),
      ];
    }

    if (element.kind === "section") {
      return element.sectionId === "bookmarks" ? _getBookmarkFiles() : _getCommentFiles();
    }

    if (element.kind === "markerFile") {
      return element.sectionId === "bookmarks"
        ? _getBookmarkItems(element.fileUri)
        : _getCommentItems(element.fileUri);
    }

    return [];
  }

  return {
    onDidChangeTreeData,
    getTreeItem: _getTreeItem,
    getChildren,
    setVisible,
    refreshBookmarks,
    refreshComments,
    refreshCreated,
    documentOpened,
    documentClosed,
    removeComment,
    refreshAll,
  };
}
