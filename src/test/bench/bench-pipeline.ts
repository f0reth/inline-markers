import * as assert from "node:assert";

import * as vscode from "vscode";

import { createBetterComments } from "../../comments";
import { createDiagnosticLine } from "../../diagnostic-line";
import { createDiagnosticPipeline } from "../../diagnostic-pipeline";
import { createGutterDecorators } from "../../gutter";
import { BenchResult, measure, printResults } from "./stats";
import {
  DIAG_LINE_SETTINGS,
  asFreshEditor,
  benchContext,
  makeDiagnostics,
  openRealisticEditor,
} from "./utils";

// 全体の 10% の行をブックマーク登録した状態を模す（ガター抑制ルックアップの実コストを計測）。
function makeBookmarkedLines(lineCount: number): Set<number> {
  const lines = new Set<number>();
  for (let line = 0; line < lineCount; line += 10) lines.add(line);
  return lines;
}

export async function runPipelineBench() {
  const gutters = createGutterDecorators(benchContext);
  const diagLine = createDiagnosticLine();
  diagLine.updateSettings(DIAG_LINE_SETTINGS);
  const better = createBetterComments();

  // 実 DiagnosticCollection に登録し、updateDiagnosticsOnly 内の languages.getDiagnostics()
  // が実際の VS Code 診断 API を経由して読み込む。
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

  // タグ付きコメントを含む実コード相当の文書。updateAll のコメント解析・描画も実コストで走る。
  const lineCount = 10000;
  const editor = await openRealisticEditor(lineCount);
  const { uri } = editor.document;

  const results: BenchResult[] = [];

  for (const count of [100, 1000, 10000]) {
    collection.set(uri, makeDiagnostics(count, lineCount));
    // 他の診断ソース（言語サーバ等）が混入していないこと
    assert.strictEqual(vscode.languages.getDiagnostics(uri).length, count);

    for (const suppress of [false, true]) {
      bookmarkedLines = suppress ? makeBookmarkedLines(lineCount) : new Set<number>();
      const tag = suppress ? "bookmark-suppress" : "no-suppress";

      results.push(
        await measure(`pipeline updateDiagnosticsOnly (${count} diag, ${tag})`, () => {
          pipeline.updateDiagnosticsOnly(asFreshEditor(editor));
        }),
        await measure(`pipeline updateDiagnosticsOnly (${count} diag, ${tag}, unchanged)`, () => {
          pipeline.updateDiagnosticsOnly(editor);
        }),
      );
      results.push(
        await measure(`pipeline updateAll (${count} diag, ${tag})`, () => {
          pipeline.updateAll(asFreshEditor(editor));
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
