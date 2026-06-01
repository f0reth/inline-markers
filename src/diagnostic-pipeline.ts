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

// extension.ts の診断更新パイプライン（ガター + インライン行 + コメント）をまとめたファクトリ。
// 状態（severityMap / lineOptions / gutterPairs / timeout / diagTimeout）はクロージャに閉じ込め、
// 外部依存（gutters / diagLine / better / ブックマーク / enabled フラグ / アクティブエディタ）は注入する。
export function createDiagnosticPipeline(deps: PipelineDeps) {
  const { gutters, diagLine, better, getBookmarkedLines } = deps;

  const gutterPairs: [TextEditorDecorationType, DiagnosticSeverity][] = [
    [gutters.errorGutter, DiagnosticSeverity.Error],
    [gutters.warnGutter, DiagnosticSeverity.Warning],
    [gutters.infoGutter, DiagnosticSeverity.Information],
    [gutters.hintGutter, DiagnosticSeverity.Hint],
  ];

  const severityMap = new Map<DiagnosticSeverity, DecorationOptions[]>([
    [DiagnosticSeverity.Error, []],
    [DiagnosticSeverity.Warning, []],
    [DiagnosticSeverity.Information, []],
    [DiagnosticSeverity.Hint, []],
  ]);
  const lineOptions: ILineOptions[] = [];

  function updateDiagnosticsOnly(editor: TextEditor | undefined) {
    if (!editor) return;

    const diagLineEnabled = deps.isDiagLineEnabled();
    const gutterEnabled = deps.isGutterEnabled();

    const diagnostics = languages.getDiagnostics(editor.document.uri);
    const bookmarkedLines = getBookmarkedLines(editor.document.uri);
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
