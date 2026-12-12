import {
  DecorationOptions,
  DecorationRangeBehavior,
  DiagnosticSeverity,
  Range,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  window,
} from "vscode";

export interface ILineOptions {
  severity: DiagnosticSeverity;
  message: string;
  range: Range;
}

export type DiagnosticCollapseMode = "concat" | "highest";

export interface IDiagnosticLineSettings {
  showLine: boolean;
  errorLabelBg: string;
  warnLabelBg: string;
  errFontColor: string;
  warnFontColor: string;
  maxLineLength: number;
  collapseMode: DiagnosticCollapseMode;
}

// Collapse diagnostics to at most one entry per line. Only Error / Warning are
// considered (the only severities with a renderable decorator); Info / Hint are
// dropped to preserve current inline behavior.
export function collapseByLine(
  opts: ILineOptions[],
  mode: DiagnosticCollapseMode,
): Map<number, { severity: DiagnosticSeverity; message: string }> {
  const byLine = new Map<number, ILineOptions[]>();
  for (const o of opts) {
    if (o.severity !== DiagnosticSeverity.Error && o.severity !== DiagnosticSeverity.Warning) {
      continue;
    }
    const { line } = o.range.start;
    const group = byLine.get(line);
    if (group) group.push(o);
    else byLine.set(line, [o]);
  }

  const result = new Map<number, { severity: DiagnosticSeverity; message: string }>();
  for (const [line, group] of byLine) {
    // DiagnosticSeverity: Error=0 < Warning=1. A smaller number is more severe.
    const topSeverity = group.reduce(
      (min, o) => (o.severity < min ? o.severity : min),
      group[0].severity,
    );
    const message =
      mode === "highest"
        ? group.find((o) => o.severity === topSeverity)!.message
        : group.map((o) => o.message).join(" / ");
    result.set(line, { severity: topSeverity, message });
  }
  return result;
}

export function truncateMessage(message: string, maxLineLength: number): string {
  if (maxLineLength > 0 && message.length > maxLineLength) {
    return `${message.substring(0, maxLineLength)}...`;
  }
  return message;
}

function createDeco(bgColor: string, color: string) {
  return window.createTextEditorDecorationType({
    after: { margin: "0 0 0 30px", backgroundColor: bgColor, color },
    rangeBehavior: DecorationRangeBehavior.ClosedOpen,
  });
}

export function createDiagnosticLine() {
  const lineDecorators = new Map<DiagnosticSeverity, TextEditorDecorationType>();
  const lineOpts = new Map<string, ILineOptions[]>();
  let settings: IDiagnosticLineSettings = {
    showLine: false,
    errorLabelBg: "#d32f2f88",
    warnLabelBg: "#ff980088",
    errFontColor: "#efefef",
    warnFontColor: "#000000",
    maxLineLength: 0,
    collapseMode: "concat",
  };

  const categorizedOpts = new Map<DiagnosticSeverity, DecorationOptions[]>();

  function updateSettings(newSettings: IDiagnosticLineSettings) {
    settings = newSettings;

    for (const deco of lineDecorators.values()) deco.dispose();
    lineDecorators.clear();

    if (!settings.showLine) return;

    const errorDeco = createDeco(settings.errorLabelBg, settings.errFontColor);
    const warnDeco = createDeco(settings.warnLabelBg, settings.warnFontColor);

    lineDecorators.set(DiagnosticSeverity.Error, errorDeco);
    lineDecorators.set(DiagnosticSeverity.Warning, warnDeco);

    categorizedOpts.clear();
    for (const k of lineDecorators.keys()) categorizedOpts.set(k, []);
  }

  function updateForTextDocument(uri: Uri, opts: ILineOptions[]) {
    lineOpts.set(uri.toString(), opts);
  }

  // renders the stored diagnostics of editor's document into editor; whether it is the active
  // editor is the caller's concern
  function showForEditor(editor: TextEditor) {
    if (!settings.showLine) return;
    const opts = lineOpts.get(editor.document.uri.toString());
    if (!opts) return;

    for (const k of categorizedOpts.keys()) categorizedOpts.set(k, []);

    const collapsed = collapseByLine(opts, settings.collapseMode);
    for (const [line, { severity, message: rawMessage }] of collapsed) {
      if (!categorizedOpts.has(severity)) continue;
      if (line < 0 || line >= editor.document.lineCount) continue;

      const lineEnd = editor.document.lineAt(line).range.end;
      const currentRange = new Range(lineEnd, lineEnd);

      const message = truncateMessage(rawMessage, settings.maxLineLength);

      categorizedOpts.get(severity)?.push({
        range: currentRange,
        // \u00a0 = non-breaking space \u2014 prevents VS Code from trimming leading/trailing whitespace
        renderOptions: { after: { contentText: `\u00a0${message}\u00a0` } },
      });
    }

    for (const [severity, deco] of lineDecorators.entries()) {
      editor.setDecorations(deco, categorizedOpts.get(severity)!);
    }
  }

  function removeForTextDocument(uri: Uri) {
    lineOpts.delete(uri.toString());
  }

  function dispose() {
    for (const d of lineDecorators.values()) d.dispose();
    lineDecorators.clear();
    lineOpts.clear();
  }

  return {
    updateSettings,
    updateForTextDocument,
    showForEditor,
    removeForTextDocument,
    dispose,
  };
}
