import * as vscode from "vscode";

const ICONS: [vscode.DiagnosticSeverity, string][] = [
  [vscode.DiagnosticSeverity.Error, "error"],
  [vscode.DiagnosticSeverity.Warning, "warn"],
  [vscode.DiagnosticSeverity.Information, "info"],
  [vscode.DiagnosticSeverity.Hint, "hint"],
];

export function createGutterDecorators(context: Pick<vscode.ExtensionContext, "asAbsolutePath">) {
  const bySeverity: ReadonlyMap<vscode.DiagnosticSeverity, vscode.TextEditorDecorationType> =
    new Map(
      ICONS.map(([severity, icon]) => [
        severity,
        vscode.window.createTextEditorDecorationType({
          gutterIconPath: context.asAbsolutePath(`images/${icon}.svg`),
          gutterIconSize: "80%",
        }),
      ]),
    );

  function dispose() {
    for (const d of bySeverity.values()) d.dispose();
  }

  return { bySeverity, dispose };
}
