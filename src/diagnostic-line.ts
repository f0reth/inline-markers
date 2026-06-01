import {
  DecorationOptions,
  DecorationRangeBehavior,
  DiagnosticSeverity,
  Disposable,
  Range,
  TextEditorDecorationType,
  Uri,
  window,
} from "vscode";

export interface ILineOptions {
  severity: DiagnosticSeverity;
  message: string;
  range: Range;
}

export interface IDiagnosticLineSettings {
  showLine: boolean;
  errorLabelBg: string;
  warnLabelBg: string;
  errFontColor: string;
  warnFontColor: string;
  maxLineLength: number;
}

export function createDiagnosticLine() {
  const lineDecorators = new Map<DiagnosticSeverity, TextEditorDecorationType>();
  const lineOpts = new Map<string, ILineOptions[]>();
  const disposables: Disposable[] = [];
  let settings: IDiagnosticLineSettings = {
    showLine: false,
    errorLabelBg: "#d32f2f88",
    warnLabelBg: "#ff980088",
    errFontColor: "#efefef",
    warnFontColor: "#000000",
    maxLineLength: 0,
  };

  const defaultDecoration = window.createTextEditorDecorationType({});
  disposables.push(defaultDecoration);

  const categorizedOpts = new Map<DiagnosticSeverity, DecorationOptions[]>();

  function updateSettings(newSettings: IDiagnosticLineSettings) {
    settings = newSettings;

    for (const deco of lineDecorators.values()) deco.dispose();
    lineDecorators.clear();

    if (!settings.showLine) return;

    const createDeco = (bgColor: string, color: string) =>
      window.createTextEditorDecorationType({
        after: { margin: "0 0 0 30px", backgroundColor: bgColor, color },
        rangeBehavior: DecorationRangeBehavior.ClosedOpen,
      });

    const errorDeco = createDeco(settings.errorLabelBg, settings.errFontColor);
    const warnDeco = createDeco(settings.warnLabelBg, settings.warnFontColor);

    lineDecorators.set(DiagnosticSeverity.Error, errorDeco);
    lineDecorators.set(DiagnosticSeverity.Warning, warnDeco);
    disposables.push(errorDeco, warnDeco);

    categorizedOpts.clear();
    for (const k of lineDecorators.keys()) categorizedOpts.set(k, []);
  }

  function updateForTextDocument(uri: Uri, opts: ILineOptions[]) {
    lineOpts.set(uri.path, opts);
  }

  function showLineDecoratorForDocument(uri: Uri) {
    if (!settings.showLine) return;
    const active = window.activeTextEditor;
    const opts = lineOpts.get(uri.path);
    if (!active || !opts || active.document.uri.path !== uri.path) return;

    for (const k of categorizedOpts.keys()) categorizedOpts.set(k, []);

    for (const { severity, message: rawMessage, range } of opts) {
      if (!categorizedOpts.has(severity)) continue;

      const { line } = range.start;
      if (line < 0 || line >= active.document.lineCount) continue;

      const lineEnd = active.document.lineAt(line).range.end;
      const currentRange = new Range(lineEnd, lineEnd);

      let message = rawMessage;
      if (settings.maxLineLength > 0 && message.length > settings.maxLineLength) {
        message = `${message.substring(0, settings.maxLineLength)}...`;
      }

      categorizedOpts.get(severity)?.push({
        range: currentRange,
        // \u00a0 = non-breaking space \u2014 prevents VS Code from trimming leading/trailing whitespace
        renderOptions: { after: { contentText: `\u00a0${message}\u00a0` } },
      });
    }

    for (const [severity, deco] of lineDecorators.entries()) {
      active.setDecorations(deco, categorizedOpts.get(severity)!);
    }
  }

  function removeForTextDocument(uri: Uri) {
    lineOpts.delete(uri.path);
  }

  function dispose() {
    for (const d of disposables) d.dispose();
    lineDecorators.clear();
    lineOpts.clear();
  }

  return {
    updateSettings,
    updateForTextDocument,
    showLineDecoratorForDocument,
    removeForTextDocument,
    dispose,
  };
}
