import { Range, TextEditor, Uri } from "vscode";

import { createBetterComments } from "./comments";
import { createDebouncer } from "./debounce";
import { Decoration, createDecorationSetter } from "./decoration-setter";
import { ILineOptions, createDiagnosticLine } from "./diagnostic-line";
import { SplitDiagnosticInput, splitDiagnostics } from "./diagnostic-split";
import { createDiagnosticTracker } from "./diagnostic-tracker";
import { createGutterDecorators } from "./gutter";

export interface PipelineDeps {
  gutters: ReturnType<typeof createGutterDecorators>;
  diagLine: ReturnType<typeof createDiagnosticLine>;
  better: ReturnType<typeof createBetterComments>;
  getBookmarkedLines: (uri: Uri) => Set<number>;
  isGutterEnabled: () => boolean;
  isDiagLineEnabled: () => boolean;
  // the editors to keep up to date (every visible one, split editors included)
  getEditors: () => readonly TextEditor[];
}

// 振り分け対象の診断。severity / startLine で splitDiagnostics が振り分け、
// range / message は呼び出し側が DecorationOptions / ILineOptions を組むために透過させる。
interface DiagnosticItem extends SplitDiagnosticInput {
  range: Range;
  message: string;
}

// Lowercases the path before toString(), which percent-encodes non-ASCII characters and would
// hide their case ("Ä" → "%C3%84", "ä" → "%C3%A4"). VS Code builds its diagnostic keys the same way.
const looseUriKey = (uri: Uri) => uri.with({ path: uri.path.toLowerCase() }).toString();

// extension.ts の診断更新パイプライン（ガター + インライン行 + コメント）をまとめたファクトリ。
// 振り分けの中核は純粋関数 splitDiagnostics に委譲し、ここは VS Code API への配線に徹する。
// 状態（2 つのデバウンサと診断位置のトラッカー）はクロージャに閉じ込め、
// 外部依存（gutters / diagLine / better / ブックマーク / enabled フラグ / 対象エディタ）は注入する。
export function createDiagnosticPipeline(deps: PipelineDeps) {
  const { gutters, diagLine, better, getBookmarkedLines } = deps;
  const setDecorations = createDecorationSetter();
  const tracker = createDiagnosticTracker();

  function readItems(editor: TextEditor): DiagnosticItem[] {
    return tracker.read(editor.document).map(({ diagnostic, range }) => ({
      severity: diagnostic.severity,
      startLine: range.start.line,
      range,
      message: diagnostic.message,
    }));
  }

  function drawInline(editor: TextEditor, items: readonly DiagnosticItem[]) {
    const lineOptions: ILineOptions[] = items.map((d) => ({
      severity: d.severity,
      message: d.message,
      line: d.startLine,
    }));
    diagLine.updateForTextDocument(editor.document.uri, lineOptions);
    diagLine.showForEditor(editor);
  }

  // Redraws the inline messages only: cheap enough to run on every keystroke.
  function showInline(editor: TextEditor) {
    if (deps.isDiagLineEnabled()) drawInline(editor, readItems(editor));
  }

  function updateDiagnosticsOnly(editor: TextEditor) {
    const diagLineEnabled = deps.isDiagLineEnabled();
    const gutterEnabled = deps.isGutterEnabled();

    const bookmarkedLines = getBookmarkedLines(editor.document.uri);
    const items = readItems(editor);

    const { gutterBySeverity, inline } = splitDiagnostics(
      items,
      bookmarkedLines,
      editor.document.lineCount,
      diagLineEnabled,
    );

    for (const [severity, gutter] of gutters.bySeverity) {
      const matched = gutterBySeverity.get(severity) ?? [];
      // no hoverMessage: VS Code already shows the diagnostic when hovering its range
      const decorations: Decoration[] = gutterEnabled
        ? matched.map((d) => ({ range: d.range }))
        : [];
      setDecorations(editor, gutter, decorations);
    }

    if (diagLineEnabled) drawInline(editor, inline);
  }

  function updateAll(editor: TextEditor) {
    updateDiagnosticsOnly(editor);
    better.analyzeDocument(editor.document);
    better.showForEditor(editor);
  }

  function updateEditors() {
    for (const editor of deps.getEditors()) updateAll(editor);
  }

  const updateDebouncer = createDebouncer(updateEditors, 200);
  const diagDebouncer = createDebouncer(() => {
    for (const editor of deps.getEditors()) updateDiagnosticsOnly(editor);
  }, 200);

  const scheduleUpdate = (immediate = false) => {
    if (immediate) {
      updateDebouncer.cancel();
      updateEditors();
      return;
    }
    updateDebouncer.schedule();
  };

  // changedUris: the documents whose diagnostics changed. Only visible ones are drawn, and
  // showing another document runs a full update, so changes to other documents are ignored.
  const scheduleDiagnosticsUpdate = (changedUris: readonly Uri[]) => {
    // getDiagnostics() ignores path case on case-insensitive file systems; matching loosely
    // costs at most one redundant update, whereas a strict match could miss one
    const changed = new Set(changedUris.map(looseUriKey));
    const affected = deps.getEditors().filter((e) => changed.has(looseUriKey(e.document.uri)));
    if (affected.length === 0) return;
    // an edit may come before the debounced update: follow the new diagnostics from now on
    for (const { document } of affected) tracker.read(document);
    diagDebouncer.schedule();
  };

  function dispose() {
    updateDebouncer.cancel();
    diagDebouncer.cancel();
  }

  return {
    updateDiagnosticsOnly,
    updateAll,
    showInline,
    trackEdit: tracker.applyEdit,
    scheduleUpdate,
    scheduleDiagnosticsUpdate,
    dispose,
  };
}
