import * as vscode from "vscode";

import { ILineOptions, createDiagnosticLine } from "../../diagnostic-line";
import { BenchResult, measure, printResults } from "./stats";
import { DIAG_LINE_SETTINGS, asFreshEditor } from "./utils";

// perLine > 1 で同じ行に複数の診断を置き、collapseByLine の集約（concat / highest）を通す。
function makeDiagnosticOpts(count: number, perLine: number): ILineOptions[] {
  return Array.from({ length: count }, (_, i) => {
    const line = Math.floor(i / perLine);
    return {
      severity: i % 2 === 0 ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
      message: `Diagnostic message #${i}`,
      line,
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
  // 実際の描画先と同じく、表示中（アクティブ）のエディタに描画させる
  const editor = await vscode.window.showTextDocument(doc);
  const { uri } = doc;

  const results: BenchResult[] = [];

  const run = async (label: string, opts: ILineOptions[]) => {
    results.push(
      await measure(`diagnostic-line updateForDoc+showLine (${label})`, () => {
        diagLine.updateForTextDocument(uri, opts);
        diagLine.showForEditor(asFreshEditor(editor));
      }),
      await measure(`diagnostic-line updateForDoc+showLine (${label}, unchanged)`, () => {
        diagLine.updateForTextDocument(uri, opts);
        diagLine.showForEditor(editor);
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
