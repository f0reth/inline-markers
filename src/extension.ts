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

export function activate(context: ExtensionContext) {
  const _activateStart = performance.now();
  const gutters = createGutterDecorators(context);
  const diagLine = createDiagnosticLine();
  const better = createBetterComments();
  const bookmarkManager = createBookmarkManager(context, {
    getActiveEditor: () => window.activeTextEditor,
  });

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
    getActiveEditor: () => window.activeTextEditor,
  });
  context.subscriptions.push(gutters, diagLine, bookmarkManager, pipeline, better);
  const { updateDiagnosticsOnly, scheduleUpdate, scheduleDiagnosticsUpdate } = pipeline;

  const onTextChange = createTextChangeHandler({
    diagLine,
    bookmarkManager,
    scheduleUpdate: () => scheduleUpdate(),
    getActiveEditor: () => window.activeTextEditor,
  });

  // drops the per-document caches of a closed, deleted or renamed-away document
  function forgetDocument(uri: Uri) {
    better.removeForDocument(uri);
    diagLine.removeForTextDocument(uri);
  }

  context.subscriptions.push(
    bookmarkManager.onDidChange((uri) => {
      markersTreeProvider.refreshBookmarks(uri);

      // ブックマーク行の診断ガターアイコン抑制を即時に再計算する。
      // uri 指定なし（全削除）はすべてのファイルが対象なのでアクティブエディタを常に更新する。
      const active = window.activeTextEditor;
      if (active && (uri === undefined || uri === active.document.uri.toString())) {
        updateDiagnosticsOnly(active);
      }
    }),
  );

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor((editor) => {
      bookmarkManager.updateDecorations(editor);
      scheduleUpdate(true);
    }),
    workspace.onDidChangeTextDocument((e) => void onTextChange(e)),
    workspace.onDidCloseTextDocument((doc) => {
      forgetDocument(doc.uri);
      if (workspace.getWorkspaceFolder(doc.uri)) {
        markersTreeProvider.documentClosed(doc.uri.toString());
      } else {
        // The workspace watcher cannot invalidate files outside its roots.
        markersTreeProvider.removeComment(doc.uri.toString());
      }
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
        void markersTreeProvider.refreshAll();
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
    workspace.onDidChangeWorkspaceFolders(() => void markersTreeProvider.refreshAll()),
    workspace.onDidSaveTextDocument((doc) => {
      markersTreeProvider.refreshComments(doc.uri.toString());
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
        markersTreeProvider.removeComment(oldUri.toString());
        markersTreeProvider.refreshCreated(newUri.toString());
      }
    }),
    commands.registerCommand("inline-markers.markers.refresh", () => {
      void markersTreeProvider.refreshAll();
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
      async (item: BookmarkItemTreeItem) => {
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
      bookmarkManager.jump(bookmark);
    }),
  );

  scheduleUpdate(true);
  activationDuration = performance.now() - _activateStart;
  return { activationDuration };
}

export function deactivate() {
  // context.subscriptions に任せる
}
