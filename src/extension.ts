import { ExtensionContext, Uri, commands, languages, window, workspace } from "vscode";

import { createBookmarkManager } from "./bookmark";
import { createBetterComments } from "./comments";
import { createDiagnosticLine, readDiagnosticLineSettings } from "./diagnostic-line";
import { createDiagnosticPipeline } from "./diagnostic-pipeline";
import { createGutterDecorators } from "./gutter";
import {
  BookmarkItemTreeItem,
  MarkerFileTreeItem,
  createMarkersTreeProvider,
} from "./markers-tree";
import { createTextChangeHandler } from "./text-change-handler";
import { Bookmark } from "./types";

export let activationDuration = -1;

// The editors kept up to date: every visible one. Visible output panels are left out unless
// focused, as a log being written would keep postponing the debounced update of the others.
function getEditors() {
  return window.visibleTextEditors.filter(
    (e) => e === window.activeTextEditor || e.document.uri.scheme !== "output",
  );
}

export function activate(context: ExtensionContext) {
  const _activateStart = performance.now();
  const gutters = createGutterDecorators(context);
  const diagLine = createDiagnosticLine();
  const better = createBetterComments();
  const bookmarkManager = createBookmarkManager(context, { getEditors });

  const markersTreeProvider = createMarkersTreeProvider({
    getBookmarks: bookmarkManager.getBookmarks,
    getBookmarksForUri: bookmarkManager.getBookmarksForUri,
    getScanConfig: better.getScanConfig,
  });

  const markersTreeView = window.createTreeView("inline-markers.markers", {
    treeDataProvider: markersTreeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(markersTreeView);
  context.subscriptions.push(
    markersTreeView.onDidChangeVisibility((e) => {
      markersTreeProvider.setVisible(e.visible);
    }),
  );

  let gutterEnabled = true;
  let diagLineEnabled = true;

  function updateSettings() {
    const config = workspace.getConfiguration("inline-markers");
    gutterEnabled = config.get("gutter.enabled", true);
    const lineSettings = readDiagnosticLineSettings(config);
    diagLineEnabled = lineSettings.showLine;
    diagLine.updateSettings(lineSettings);
  }

  updateSettings();

  const pipeline = createDiagnosticPipeline({
    gutters,
    diagLine,
    better,
    getBookmarkedLines: (uri) => bookmarkManager.getBookmarkedLines(uri),
    isGutterEnabled: () => gutterEnabled,
    isDiagLineEnabled: () => diagLineEnabled,
    getEditors,
  });
  context.subscriptions.push(gutters, diagLine, bookmarkManager, pipeline, better);
  const { updateDiagnosticsOnly, updateAll, scheduleUpdate, scheduleDiagnosticsUpdate } = pipeline;

  const onTextChange = createTextChangeHandler({
    pipeline,
    bookmarkManager,
    scheduleUpdate: () => scheduleUpdate(),
    getActiveEditor: () => window.activeTextEditor,
    getEditors,
  });

  // a failed scan is tried again on the next event
  function refreshMarkers() {
    markersTreeProvider.refreshAll().catch((error: unknown) => {
      console.error("Inline Markers: refreshing the markers failed", error);
    });
  }

  // drops the per-document caches of a closed, deleted or renamed-away document
  function forgetDocument(uri: Uri) {
    better.removeForDocument(uri);
    diagLine.removeForTextDocument(uri);
  }

  context.subscriptions.push(
    bookmarkManager.onDidChange((uri) => {
      markersTreeProvider.refreshBookmarks(uri);

      // ブックマーク行の診断ガターアイコン抑制を即時に再計算する。
      // uri 指定なし（全削除）はすべてのファイルが対象なので表示中のエディタをすべて更新する。
      for (const editor of getEditors()) {
        if (uri === undefined || uri === editor.document.uri.toString())
          updateDiagnosticsOnly(editor);
      }
    }),
  );

  function redrawEditors() {
    for (const editor of getEditors()) bookmarkManager.updateDecorations(editor);
    scheduleUpdate(true);
  }

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      bookmarkManager.updateDecorations(editor);
      updateAll(editor);
    }),
    window.onDidChangeVisibleTextEditors(redrawEditors),
    workspace.onDidChangeTextDocument((e) => void onTextChange(e)),
    workspace.onDidOpenTextDocument((doc) => {
      markersTreeProvider.documentOpened(doc.uri.toString());
    }),
    workspace.onDidCloseTextDocument((doc) => {
      forgetDocument(doc.uri);
      const watched = workspace.getWorkspaceFolder(doc.uri) !== undefined;
      markersTreeProvider.documentClosed(doc.uri.toString(), watched);
    }),
    workspace.onDidChangeConfiguration((e) => {
      const commentsChanged = e.affectsConfiguration("inline-markers.comments");
      if (e.affectsConfiguration("inline-markers")) {
        updateSettings();
        // Recreate the tag decorators before scheduling a redraw.
        if (commentsChanged) better.updateSettingsAndRecreate();
        scheduleUpdate(true);
      }
      if (
        commentsChanged ||
        e.affectsConfiguration("search.exclude") ||
        e.affectsConfiguration("files.exclude") ||
        e.affectsConfiguration("files.watcherExclude")
      ) {
        refreshMarkers();
      }
    }),
    languages.onDidChangeDiagnostics((e) => scheduleDiagnosticsUpdate(e.uris)),
  );

  const watcher = workspace.createFileSystemWatcher("**/*");
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate((uri) => markersTreeProvider.refreshCreated(uri.toString())),
    watcher.onDidChange((uri) => markersTreeProvider.refreshComments(uri.toString())),
    watcher.onDidDelete((uri) => markersTreeProvider.removeComment(uri.toString())),
    workspace.onDidChangeWorkspaceFolders(() => refreshMarkers()),
    workspace.onDidSaveTextDocument((doc) => {
      const uri = doc.uri.toString();
      if (workspace.getWorkspaceFolder(doc.uri)) markersTreeProvider.refreshComments(uri);
      // files outside the workspace are not listed under Comments, but may have bookmarks
      else if (bookmarkManager.getBookmarksForUri(uri).length > 0)
        markersTreeProvider.refreshBookmarks(uri);
    }),
    workspace.onDidDeleteFiles((e) => {
      for (const file of e.files) {
        forgetDocument(file);
        markersTreeProvider.removeComment(file.toString());
      }
    }),
    workspace.onDidRenameFiles((e) => {
      for (const { oldUri, newUri } of e.files) {
        forgetDocument(oldUri);
        void bookmarkManager.renameUri(oldUri.toString(), newUri.toString());
        markersTreeProvider.removeComment(oldUri.toString());
        if (workspace.getWorkspaceFolder(newUri))
          markersTreeProvider.refreshCreated(newUri.toString());
      }
    }),
    commands.registerCommand("inline-markers.markers.refresh", () => {
      refreshMarkers();
    }),
  );

  context.subscriptions.push(
    commands.registerCommand("inline-markers.bookmark.toggle", async () => {
      const editor = window.activeTextEditor;
      if (!editor) return;
      const { line } = editor.selection.active;
      await bookmarkManager.toggle(editor.document.uri.toString(), line);
    }),
    commands.registerCommand("inline-markers.bookmark.navigateNext", () => {
      const editor = window.activeTextEditor;
      if (editor) bookmarkManager.navigateNext(editor);
    }),
    commands.registerCommand("inline-markers.bookmark.navigatePrevious", () => {
      const editor = window.activeTextEditor;
      if (editor) bookmarkManager.navigatePrevious(editor);
    }),
    commands.registerCommand("inline-markers.bookmark.clearAll", async () => {
      await bookmarkManager.clearAll();
    }),
    commands.registerCommand(
      "inline-markers.bookmark.deleteItem",
      async (item?: BookmarkItemTreeItem) => {
        // no item when run from a keybinding or another extension
        if (item?.kind !== "bookmarkItem") return;
        await bookmarkManager.deleteBookmark(item.bookmark);
      },
    ),
    commands.registerCommand(
      "inline-markers.bookmark.clearFile",
      async (arg?: MarkerFileTreeItem) => {
        const uriStr =
          arg?.kind === "markerFile"
            ? arg.fileUri
            : window.activeTextEditor?.document.uri.toString();
        if (!uriStr) return;
        await bookmarkManager.clearFile(uriStr);
      },
    ),
    commands.registerCommand("inline-markers.bookmark._jump", (bookmark: Bookmark) => {
      void bookmarkManager.jump(bookmark);
    }),
  );

  // no editor change event fires for the editors that are already visible
  redrawEditors();
  activationDuration = performance.now() - _activateStart;
  return { activationDuration };
}

export function deactivate() {
  // context.subscriptions に任せる
}
