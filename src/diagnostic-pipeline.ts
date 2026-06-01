import {
  DecorationOptions,
  DiagnosticSeverity,
  Range,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  languages,
} from "vscode";

import { createBetterComments } from "./comments";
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

const EMPTY_DECO_OPTS: DecorationOptions[] = [];

// 振り分け対象の診断。severity / startLine で splitDiagnostics が振り分け、
// range / message は呼び出し側が DecorationOptions / ILineOptions を組むために透過させる。
interface DiagnosticItem extends SplitDiagnosticInput {
  range: Range;
  message: string;
}

// extension.ts の診断更新パイプライン（ガター + インライン行 + コメント）をまとめたファクトリ。
// 振り分けの中核は純粋関数 splitDiagnostics に委譲し、ここは VS Code API への配線に徹する。
// 状態（gutterPairs / timeout / diagTimeout）はクロージャに閉じ込め、
// 外部依存（gutters / diagLine / better / ブックマーク / enabled フラグ / アクティブエディタ）は注入する。
export function createDiagnosticPipeline(deps: PipelineDeps) {
  const { gutters, diagLine, better, getBookmarkedLines } = deps;

  const gutterPairs: [TextEditorDecorationType, DiagnosticSeverity][] = [
    [gutters.errorGutter, DiagnosticSeverity.Error],
    [gutters.warnGutter, DiagnosticSeverity.Warning],
    [gutters.infoGutter, DiagnosticSeverity.Information],
    [gutters.hintGutter, DiagnosticSeverity.Hint],
  ];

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

    for (const [gutter, severity] of gutterPairs) {
      const matched = gutterBySeverity.get(severity) ?? [];
      const decorations: DecorationOptions[] = gutterEnabled
        ? matched.map((d) => ({ range: d.range, hoverMessage: d.message }))
        : EMPTY_DECO_OPTS;
      editor.setDecorations(gutter, decorations);
    }

    if (diagLineEnabled) {
      const lineOptions: ILineOptions[] = inline.map((d) => {
        const lineEnd = editor.document.lineAt(d.startLine).range.end;
        return {
          severity: d.severity,
          message: d.message,
          range: new Range(lineEnd, lineEnd),
        };
      });
      diagLine.updateForTextDocument(editor.document.uri, lineOptions);
      diagLine.showLineDecoratorForDocument(editor.document.uri);
    }
  }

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
      updateAll(deps.getActiveEditor());
      return;
    }
    timeout = setTimeout(() => updateAll(deps.getActiveEditor()), 200);
  };

  const scheduleDiagnosticsUpdate = () => {
    if (diagTimeout) clearTimeout(diagTimeout);
    diagTimeout = setTimeout(() => updateDiagnosticsOnly(deps.getActiveEditor()), 200);
  };

  function dispose() {
    if (timeout) clearTimeout(timeout);
    if (diagTimeout) clearTimeout(diagTimeout);
  }

  return { updateDiagnosticsOnly, updateAll, scheduleUpdate, scheduleDiagnosticsUpdate, dispose };
}
