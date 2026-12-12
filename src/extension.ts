import { ExtensionContext, commands, languages, window, workspace } from "vscode";

import { createBookmarkManager } from "./bookmark";
import { createBetterComments } from "./comments";
import { DiagnosticCollapseMode, createDiagnosticLine } from "./diagnostic-line";
import { createDiagnosticPipeline } from "./diagnostic-pipeline";
import { createGutterDecorators } from "./gutter";
import {
  BookmarkFileTreeItem,
  BookmarkItemTreeItem,
  createMarkersTreeProvider,
} from "./markers-tree";
import { Bookmark } from "./types";

export let activationDuration = -1;

export function activate(context: ExtensionContext) {
  const _activateStart = performance.now();
  const gutters = createGutterDecorators(context);
  context.subscriptions.push({ dispose: () => gutters.dispose() });

  const diagLine = createDiagnosticLine();
  context.subscriptions.push({ dispose: () => diagLine.dispose() });

  const better = createBetterComments();

  // assigned once the markers tree is created below. It must stay `let`: as a `const` declared
  // there, the callback passed to createBookmarkManager would reference it before definition.
  // oxlint-disable-next-line prefer-const
  let onBookmarksChanged: ((uri?: string) => void) | undefined;

  const bookmarkManager = createBookmarkManager(context, (uri?) => onBookmarksChanged?.(uri));
  context.subscriptions.push({ dispose: () => bookmarkManager.dispose() });

  const markersTreeProvider = createMarkersTreeProvider(bookmarkManager.getBookmarks);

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
    diagLineEnabled = config.get("diagnosticLine.enabled", true);
    diagLine.updateSettings({
      showLine: diagLineEnabled,
      errorLabelBg: config.get("diagnosticLine.errorLabelBg", "#d32f2f88"),
      warnLabelBg: config.get("diagnosticLine.warnLabelBg", "#ff980088"),
      errFontColor: config.get("diagnosticLine.errFontColor", "#efefef"),
      warnFontColor: config.get("diagnosticLine.warnFontColor", "#000000"),
      maxLineLength: config.get("diagnosticLine.maxLineLength", 120),
      collapseMode: config.get<DiagnosticCollapseMode>("diagnosticLine.collapseMode", "concat"),
    });
    better.updateSettingsAndRecreate();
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
  context.subscriptions.push({ dispose: () => pipeline.dispose() });
  const { updateDiagnosticsOnly, scheduleUpdate, scheduleDiagnosticsUpdate } = pipeline;

  onBookmarksChanged = (uri?) => {
    if (uri) markersTreeProvider.refreshBookmarks(uri);
    else markersTreeProvider.refreshBookmarks();

    // ブックマーク行の診断ガターアイコン抑制を即時に再計算する。
    // uri 指定なし（全削除）はすべてのファイルが対象なのでアクティブエディタを常に更新する。
    const active = window.activeTextEditor;
    if (active && (uri === undefined || uri === active.document.uri.toString())) {
      updateDiagnosticsOnly(active);
    }
  };

  context.subscriptions.push(
    window.onDidChangeActiveTextEditor((editor) => {
      bookmarkManager.updateDecorations(editor);
      scheduleUpdate(true);
    }),
    workspace.onDidChangeTextDocument((e) => {
      if (e.document === window.activeTextEditor?.document) {
        if (
          e.contentChanges.length > 0 &&
          e.contentChanges.every((c) => c.range.isSingleLine && !c.text.includes("\n"))
        ) {
          diagLine.showLineDecoratorForDocument(e.document.uri);
        }
        scheduleUpdate();
      }
      void bookmarkManager.shiftBookmarks(e.document.uri.toString(), e);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      better.removeForDocument(doc.uri);
      diagLine.removeForTextDocument(doc.uri);
    }),
    workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("inline-markers")) {
        updateSettings();
        scheduleUpdate(true);
      }
      if (
        e.affectsConfiguration("inline-markers.comments.tags") ||
        e.affectsConfiguration("inline-markers.comments.exclude") ||
        e.affectsConfiguration("inline-markers.comments.multilineComments")
      ) {
        void markersTreeProvider.refreshAll();
      }
    }),
    languages.onDidChangeDiagnostics(() => scheduleDiagnosticsUpdate()),
    { dispose: () => better.dispose() },
  );

  context.subscriptions.push(
    workspace.onDidSaveTextDocument((doc) => {
      markersTreeProvider.refreshComments(doc.uri.toString());
    }),
    workspace.onDidDeleteFiles((e) => {
      for (const file of e.files) {
        better.removeForDocument(file);
        diagLine.removeForTextDocument(file);
        markersTreeProvider.removeComment(file.toString());
      }
    }),
    workspace.onDidRenameFiles((e) => {
      for (const { oldUri, newUri } of e.files) {
        better.removeForDocument(oldUri);
        diagLine.removeForTextDocument(oldUri);
        markersTreeProvider.removeComment(oldUri.toString());
        markersTreeProvider.refreshComments(newUri.toString());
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
      bookmarkManager.navigateNext();
    }),
    commands.registerCommand("inline-markers.bookmark.navigatePrevious", () => {
      bookmarkManager.navigatePrevious();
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
      async (arg?: BookmarkFileTreeItem) => {
        const uriStr =
          arg?.kind === "markerFile"
            ? arg.bookmarkUri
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
