import { Range, TextEditor, Uri, languages } from "vscode";

import { createBetterComments } from "./comments";
import { createDebouncer } from "./debounce";
import { Decoration, createDecorationSetter } from "./decoration-setter";
import { ILineOptions, createDiagnosticLine } from "./diagnostic-line";
import { SplitDiagnosticInput, splitDiagnostics } from "./diagnostic-split";
import { createGutterDecorators } from "./gutter";

export interface PipelineDeps {
  gutters: ReturnType<typeof createGutterDecorators>;
  diagLine: ReturnType<typeof createDiagnosticLine>;
  better: ReturnType<typeof createBetterComments>;
  getBookmarkedLines: (uri: Uri) => Set<number>;
  isGutterEnabled: () => boolean;
  isDiagLineEnabled: () => boolean;
  getActiveEditor: () => TextEditor | undefined;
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
// 状態（2 つのデバウンサ）はクロージャに閉じ込め、
// 外部依存（gutters / diagLine / better / ブックマーク / enabled フラグ / アクティブエディタ）は注入する。
export function createDiagnosticPipeline(deps: PipelineDeps) {
  const { gutters, diagLine, better, getBookmarkedLines } = deps;
  const setDecorations = createDecorationSetter();

  function updateDiagnosticsOnly(editor: TextEditor | undefined) {
    if (!editor) return;

    const diagLineEnabled = deps.isDiagLineEnabled();
    const gutterEnabled = deps.isGutterEnabled();

    const diagnostics = languages.getDiagnostics(editor.document.uri);
    const bookmarkedLines = getBookmarkedLines(editor.document.uri);

    const items: DiagnosticItem[] = diagnostics.map((d) => ({
      severity: d.severity,
      startLine: d.range.start.line,
      range: d.range,
      message: d.message,
    }));

    const { gutterBySeverity, inline } = splitDiagnostics(
      items,
      bookmarkedLines,
      editor.document.lineCount,
      diagLineEnabled,
    );

    for (const [severity, gutter] of gutters.bySeverity) {
      const matched = gutterBySeverity.get(severity) ?? [];
      const decorations: Decoration[] = gutterEnabled
        ? matched.map((d) => ({ range: d.range, hoverMessage: d.message }))
        : [];
      setDecorations(editor, gutter, decorations);
    }

    if (diagLineEnabled) {
      const lineOptions: ILineOptions[] = inline.map((d) => ({
        severity: d.severity,
        message: d.message,
        line: d.startLine,
      }));
      diagLine.updateForTextDocument(editor.document.uri, lineOptions);
      diagLine.showForEditor(editor);
    }
  }

  function updateAll(editor: TextEditor | undefined) {
    if (!editor) return;
    updateDiagnosticsOnly(editor);
    better.analyzeDocument(editor.document);
    better.showForEditor(editor);
  }

  const updateDebouncer = createDebouncer(() => updateAll(deps.getActiveEditor()), 200);
  const diagDebouncer = createDebouncer(() => updateDiagnosticsOnly(deps.getActiveEditor()), 200);

  const scheduleUpdate = (immediate = false) => {
    if (immediate) {
      updateDebouncer.cancel();
      updateAll(deps.getActiveEditor());
      return;
    }
    updateDebouncer.schedule();
  };

  // changedUris: the documents whose diagnostics changed. Only the active one is drawn, and
  // switching editors runs a full update, so changes to other documents are ignored.
  const scheduleDiagnosticsUpdate = (changedUris: readonly Uri[]) => {
    const active = deps.getActiveEditor();
    if (!active) return;
    // getDiagnostics() ignores path case on case-insensitive file systems; matching loosely
    // costs at most one redundant update, whereas a strict match could miss one
    const key = looseUriKey(active.document.uri);
    if (changedUris.some((uri) => looseUriKey(uri) === key)) diagDebouncer.schedule();
  };

  function dispose() {
    updateDebouncer.cancel();
    diagDebouncer.cancel();
  }

  return { updateDiagnosticsOnly, updateAll, scheduleUpdate, scheduleDiagnosticsUpdate, dispose };
}
