import {
  DecorationRangeBehavior,
  DiagnosticSeverity,
  Range,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  WorkspaceConfiguration,
  window,
} from "vscode";

import { DEFAULT_DIAGNOSTIC_LINE_SETTINGS } from "./configurations";
import { Decoration, createDecorationSetter } from "./decoration-setter";
import { DiagnosticCollapseMode, IDiagnosticLineSettings } from "./types";

// the line-end Range is built when rendering, against the document as it is at that moment
export interface ILineOptions {
  severity: DiagnosticSeverity;
  message: string;
  line: number;
}

export type { DiagnosticCollapseMode, IDiagnosticLineSettings } from "./types";

// config is the `inline-markers` section
export function readDiagnosticLineSettings(
  config: WorkspaceConfiguration,
): IDiagnosticLineSettings {
  const d = DEFAULT_DIAGNOSTIC_LINE_SETTINGS;
  return {
    showLine: config.get("diagnosticLine.enabled", d.showLine),
    errorLabelBg: config.get("diagnosticLine.errorLabelBg", d.errorLabelBg),
    warnLabelBg: config.get("diagnosticLine.warnLabelBg", d.warnLabelBg),
    errFontColor: config.get("diagnosticLine.errFontColor", d.errFontColor),
    warnFontColor: config.get("diagnosticLine.warnFontColor", d.warnFontColor),
    maxLineLength: config.get("diagnosticLine.maxLineLength", d.maxLineLength),
    collapseMode: config.get("diagnosticLine.collapseMode", d.collapseMode),
  };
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
    const group = byLine.get(o.line);
    if (group) group.push(o);
    else byLine.set(o.line, [o]);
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

// VS Code only shows the first line of a decoration's text, so line breaks become spaces
export function toSingleLine(message: string): string {
  return message
    .split(/[\r\n\u2028\u2029]+/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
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
  const setDecorations = createDecorationSetter();
  // nothing is drawn until updateSettings() turns showLine on
  let settings: IDiagnosticLineSettings = { ...DEFAULT_DIAGNOSTIC_LINE_SETTINGS, showLine: false };

  function updateSettings(newSettings: IDiagnosticLineSettings) {
    settings = newSettings;

    for (const deco of lineDecorators.values()) deco.dispose();
    lineDecorators.clear();

    if (!settings.showLine) return;

    const errorDeco = createDeco(settings.errorLabelBg, settings.errFontColor);
    const warnDeco = createDeco(settings.warnLabelBg, settings.warnFontColor);

    lineDecorators.set(DiagnosticSeverity.Error, errorDeco);
    lineDecorators.set(DiagnosticSeverity.Warning, warnDeco);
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

    const categorizedOpts = new Map<DiagnosticSeverity, Decoration[]>();
    for (const k of lineDecorators.keys()) categorizedOpts.set(k, []);

    const collapsed = collapseByLine(opts, settings.collapseMode);
    for (const [line, { severity, message: rawMessage }] of collapsed) {
      if (!categorizedOpts.has(severity)) continue;
      if (line < 0 || line >= editor.document.lineCount) continue;

      const lineEnd = editor.document.lineAt(line).range.end;
      const currentRange = new Range(lineEnd, lineEnd);

      const message = truncateMessage(toSingleLine(rawMessage), settings.maxLineLength);

      categorizedOpts.get(severity)?.push({
        range: currentRange,
        // \u00a0 = non-breaking space \u2014 prevents VS Code from trimming leading/trailing whitespace
        renderOptions: { after: { contentText: `\u00a0${message}\u00a0` } },
      });
    }

    for (const [severity, deco] of lineDecorators.entries()) {
      setDecorations(editor, deco, categorizedOpts.get(severity)!);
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
