import * as vscode from "vscode";

import { createBetterComments } from "../../comments";
import { createDiagnosticLine } from "../../diagnostic-line";
import { createDiagnosticPipeline } from "../../diagnostic-pipeline";
import { createGutterDecorators } from "../../gutter";
import { BenchResult, measure, printResults } from "./utils";

const SEVERITIES = [
  vscode.DiagnosticSeverity.Error,
  vscode.DiagnosticSeverity.Warning,
  vscode.DiagnosticSeverity.Information,
  vscode.DiagnosticSeverity.Hint,
];

function makeDiagnostics(count: number, lineCount: number): vscode.Diagnostic[] {
  return Array.from({ length: count }, (_, i) => {
    const line = i % lineCount;
    return new vscode.Diagnostic(
      new vscode.Range(line, 0, line, 1),
      `Diagnostic message #${i}`,
      SEVERITIES[i % SEVERITIES.length],
    );
  });
}

// 全体の 10% の行をブックマーク登録した状態を模す（ガター抑制ルックアップの実コストを計測）。
function makeBookmarkedLines(lineCount: number): Set<number> {
  const lines = new Set<number>();
  for (let line = 0; line < lineCount; line += 10) lines.add(line);
  return lines;
}

export async function runPipelineBench() {
  // NOTE: ext.activate() は呼ばない。本体を活性化すると onDidChangeTextDocument /
  // onDidChangeDiagnostics 等の本体購読が背景で発火し、本体側の scheduleUpdate が
  // 同時に走って計測を汚す。ここでは extensionUri から context を自作し、独立した
  // パイプラインインスタンス（専用 decorator / 専用 DiagnosticCollection）だけを計測する。
  const ext = vscode.extensions.getExtension("f0reth.inline-markers")!;
  const context = {
    asAbsolutePath: (p: string) => vscode.Uri.joinPath(ext.extensionUri, p).fsPath,
  };

  const gutters = createGutterDecorators(context);
  const diagLine = createDiagnosticLine();
  diagLine.updateSettings({
    showLine: true,
    errorLabelBg: "#d32f2f88",
    warnLabelBg: "#ff980088",
    errFontColor: "#efefef",
    warnFontColor: "#000000",
    maxLineLength: 120,
    collapseMode: "concat",
  });
  const better = createBetterComments();

  // 実 DiagnosticCollection に登録し、updateDiagnosticsOnly 内の languages.getDiagnostics()
  // が実際の VS Code 診断 API を経由して読み込む（最も現実に近い計測）。
  const collection = vscode.languages.createDiagnosticCollection("bench-pipeline");

  let bookmarkedLines = new Set<number>();
  const pipeline = createDiagnosticPipeline({
    gutters,
    diagLine,
    better,
    getBookmarkedLines: () => bookmarkedLines,
    isGutterEnabled: () => true,
    isDiagLineEnabled: () => true,
    getActiveEditor: () => vscode.window.activeTextEditor,
  });

  const lineCount = 10001;
  const doc = await vscode.workspace.openTextDocument({
    content: "\n".repeat(lineCount),
    language: "plaintext",
  });
  const editor = await vscode.window.showTextDocument(doc);
  const { uri } = doc;

  const results: BenchResult[] = [];

  for (const count of [100, 1000, 10000]) {
    const diagnostics = makeDiagnostics(count, lineCount);
    collection.set(uri, diagnostics);

    for (const suppress of [false, true]) {
      bookmarkedLines = suppress ? makeBookmarkedLines(lineCount) : new Set<number>();
      const tag = suppress ? "bookmark-suppress" : "no-suppress";

      results.push(
        await measure(`pipeline updateDiagnosticsOnly (${count} diag, ${tag})`, () => {
          pipeline.updateDiagnosticsOnly(editor);
        }),
      );
      results.push(
        await measure(`pipeline updateAll (${count} diag, ${tag})`, () => {
          pipeline.updateAll(editor);
        }),
      );
    }
  }

  collection.dispose();
  pipeline.dispose();
  better.dispose();
  gutters.dispose();
  diagLine.dispose();
  printResults(results, "pipeline");
}
