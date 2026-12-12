import * as assert from "node:assert";

import * as vscode from "vscode";

import { runCommentsBench } from "./bench-comments";
import { runDiagnosticLineBench } from "./bench-diagnostic-line";
import { runLoadBench } from "./bench-load";
import { runMarkersTreeBench } from "./bench-markers-tree";
import { runPipelineBench } from "./bench-pipeline";

// 各ベンチは自前のインスタンス（decorator / pipeline / DiagnosticCollection）だけを計測する。
// 本体が読み込まれていると、そのイベント購読（onDidChangeActiveTextEditor → 即時 updateAll、
// onDidChangeTextDocument、onDidChangeDiagnostics）が計測中に並走して結果を汚すため、
// .vscode-test.mjs の bench ラベルはスタブ拡張をホストにしている。activation は別ラベル。
suite("Benchmarks", function () {
  this.timeout(300000);

  suiteSetup(() => {
    assert.strictEqual(
      vscode.extensions.getExtension("f0reth.inline-markers"),
      undefined,
      "the extension under test must not be loaded in the bench host",
    );
  });

  test("comments", async () => {
    await runCommentsBench();
  });
  test("diagnostic-line", async () => {
    await runDiagnosticLineBench();
  });
  test("pipeline", async () => {
    await runPipelineBench();
  });
  test("load", async () => {
    await runLoadBench();
  });
  test("markers-tree", async () => {
    await runMarkersTreeBench();
  });
});
