import {
  DecorationOptions,
  DiagnosticSeverity,
  ExtensionContext,
  Range,
  TextEditor,
  TextEditorDecorationType,
  commands,
  languages,
  window,
  workspace,
} from "vscode";

import { createBookmarkManager } from "./bookmark";
import { createBetterComments } from "./comments";
import { DiagnosticCollapseMode, ILineOptions, createDiagnosticLine } from "./diagnostic-line";
import { createGutterDecorators } from "./gutter";
import {
  BookmarkFileTreeItem,
  BookmarkItemTreeItem,
  createMarkersTreeProvider,
} from "./markers-tree";
import { Bookmark } from "./types";

export let activationDuration = -1;

const EMPTY_DECO_OPTS: DecorationOptions[] = [];

export function activate(context: ExtensionContext) {
  const _activateStart = performance.now();
  const gutters = createGutterDecorators(context);
  context.subscriptions.push({ dispose: () => gutters.dispose() });

  const diagLine = createDiagnosticLine();
  context.subscriptions.push({ dispose: () => diagLine.dispose() });

  const better = createBetterComments();

  let onBookmarksChanged: (uri?: string) => void = (_uri) => {
    void context;
  };

  const bookmarkManager = createBookmarkManager(context, (uri?) => onBookmarksChanged(uri));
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

  const gutterPairs: [TextEditorDecorationType, DiagnosticSeverity][] = [
    [gutters.errorGutter, DiagnosticSeverity.Error],
    [gutters.warnGutter, DiagnosticSeverity.Warning],
    [gutters.infoGutter, DiagnosticSeverity.Information],
    [gutters.hintGutter, DiagnosticSeverity.Hint],
  ];

  let gutterEnabled = true;
  let diagLineEnabled = true;

  const severityMap = new Map<DiagnosticSeverity, DecorationOptions[]>([
    [DiagnosticSeverity.Error, []],
    [DiagnosticSeverity.Warning, []],
    [DiagnosticSeverity.Information, []],
    [DiagnosticSeverity.Hint, []],
  ]);
  const lineOptions: ILineOptions[] = [];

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

  function updateDiagnosticsOnly(editor: TextEditor | undefined) {
    if (!editor) return;

    const diagnostics = languages.getDiagnostics(editor.document.uri);
    const bookmarkedLines = bookmarkManager.getBookmarkedLines(editor.document.uri);
    for (const arr of severityMap.values()) arr.length = 0;
    lineOptions.length = 0;

    for (const d of diagnostics) {
      const { line } = d.range.start;
      if (!bookmarkedLines.has(line)) {
        severityMap.get(d.severity)?.push({ range: d.range, hoverMessage: d.message });
      }
      if (diagLineEnabled && line >= 0 && line < editor.document.lineCount) {
        const lineEnd = editor.document.lineAt(line).range.end;
        lineOptions.push({
          severity: d.severity,
          message: d.message,
          range: new Range(lineEnd, lineEnd),
        });
      }
    }

    for (const [gutter, severity] of gutterPairs) {
      editor.setDecorations(gutter, gutterEnabled ? severityMap.get(severity)! : EMPTY_DECO_OPTS);
    }

    if (diagLineEnabled) {
      diagLine.updateForTextDocument(editor.document.uri, lineOptions);
      diagLine.showLineDecoratorForDocument(editor.document.uri);
    }
  }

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

  function updateAll(editor: TextEditor | undefined) {
    if (!editor) return;
    updateDiagnosticsOnly(editor);
    better.analyzeDocument(editor.document);
    better.showForDocument(editor.document.uri);
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let diagTimeout: ReturnType<typeof setTimeout> | undefined;

  const scheduleUpdate = (immediate = false) => {
    if (timeout) clearTimeout(timeout);
    if (immediate) {
      updateAll(window.activeTextEditor);
      return;
    }
    timeout = setTimeout(() => updateAll(window.activeTextEditor), 200);
  };

  const scheduleDiagnosticsUpdate = () => {
    if (diagTimeout) clearTimeout(diagTimeout);
    diagTimeout = setTimeout(() => updateDiagnosticsOnly(window.activeTextEditor), 200);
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
