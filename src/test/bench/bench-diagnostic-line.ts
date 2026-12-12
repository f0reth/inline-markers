import * as vscode from "vscode";

import { ILineOptions, createDiagnosticLine } from "../../diagnostic-line";
import { BenchResult, measure, printResults } from "./stats";
import { DIAG_LINE_SETTINGS } from "./utils";

// perLine > 1 で同じ行に複数の診断を置き、collapseByLine の集約（concat / highest）を通す。
function makeDiagnosticOpts(count: number, perLine: number): ILineOptions[] {
  return Array.from({ length: count }, (_, i) => {
    const line = Math.floor(i / perLine);
    return {
      severity: i % 2 === 0 ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
      message: `Diagnostic message #${i}`,
      range: new vscode.Range(line, 0, line, 0),
    };
  });
}

export async function runDiagnosticLineBench() {
  const diagLine = createDiagnosticLine();
  diagLine.updateSettings(DIAG_LINE_SETTINGS);

  const doc = await vscode.workspace.openTextDocument({
    content: "\n".repeat(10001),
    language: "plaintext",
  });
  // showLineDecoratorForDocument はアクティブエディタの文書でなければ何もしない
  await vscode.window.showTextDocument(doc);
  const { uri } = doc;

  const results: BenchResult[] = [];

  const run = async (label: string, opts: ILineOptions[]) => {
    results.push(
      await measure(`diagnostic-line updateForDoc+showLine (${label})`, () => {
        diagLine.updateForTextDocument(uri, opts);
        diagLine.showLineDecoratorForDocument(uri);
      }),
    );
  };

  for (const count of [100, 1000, 10000]) {
    await run(`${count} diagnostics`, makeDiagnosticOpts(count, 1));
  }

  const stacked = makeDiagnosticOpts(10000, 3);
  await run("10000 diagnostics, 3/line, concat", stacked);
  diagLine.updateSettings({ ...DIAG_LINE_SETTINGS, collapseMode: "highest" });
  await run("10000 diagnostics, 3/line, highest", stacked);

  diagLine.dispose();
  printResults(results, "diagnostic-line");
}
