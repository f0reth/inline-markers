import * as vscode from "vscode";

import { createBetterComments } from "../../comments";
import { createDiagnosticLine } from "../../diagnostic-line";
import { createDiagnosticPipeline } from "../../diagnostic-pipeline";
import { createGutterDecorators } from "../../gutter";
import { BenchResult, loadFixtureDocuments, measure, printResults } from "./utils";

const SEVERITIES = [
  vscode.DiagnosticSeverity.Error,
  vscode.DiagnosticSeverity.Warning,
  vscode.DiagnosticSeverity.Information,
  vscode.DiagnosticSeverity.Hint,
];

// offset で内容を変えることで、反復ごとに診断セットが実際にチャーンする（同一参照の再利用を避ける）。
function makeDiagnostics(count: number, lineCount: number, offset = 0): vscode.Diagnostic[] {
  return Array.from({ length: count }, (_, i) => {
    const line = (i + offset) % lineCount;
    return new vscode.Diagnostic(
      new vscode.Range(line, 0, line, 1),
      `Diagnostic #${i} (rev ${offset})`,
      SEVERITIES[i % SEVERITIES.length],
    );
  });
}

// updateAll 末尾の showForDocument 呼び出しをカウント用ラッパで包む。実体は呼びつつ、
// 呼び出し回数のインクリメントと「次回完了」Promise の resolve だけを追加する。
// 本体ロジック（diagnostic-pipeline.ts）には計測コードを混入させない方針のための注入。
function createCountingBetter(real: ReturnType<typeof createBetterComments>) {
  let executed = 0;
  let resolveNext: (() => void) | undefined;

  const better: ReturnType<typeof createBetterComments> = {
    ...real,
    showForDocument: (uri) => {
      real.showForDocument(uri);
      executed++;
      const r = resolveNext;
      resolveNext = undefined;
      r?.();
    },
  };

  return {
    better,
    getExecuted: () => executed,
    reset: () => {
      executed = 0;
    },
    // 次回の updateAll 完了（= showForDocument 呼び出し）を待つ Promise を張る。
    waitForNext: () => new Promise<void>((resolve) => (resolveNext = resolve)),
  };
}

export async function runLoadBench() {
  // NOTE: ext.activate() は呼ばない。bench-load は実 TextEditor.edit を発火するため、
  // 本体が活性化していると onDidChangeTextDocument が二重に反応して致命的に汚染される。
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
  const realBetter = createBetterComments();
  const counting = createCountingBetter(realBetter);

  const collection = vscode.languages.createDiagnosticCollection("bench-load");

  const pipeline = createDiagnosticPipeline({
    gutters,
    diagLine,
    better: counting.better,
    getBookmarkedLines: () => new Set<number>(),
    isGutterEnabled: () => true,
    isDiagLineEnabled: () => true,
    getActiveEditor: () => vscode.window.activeTextEditor,
  });

  const results: BenchResult[] = [];

  // --- シナリオ 1: 高速タイピング連打 -------------------------------------
  // 実 TextEditor.edit で連続編集を発火し、各編集後に実 scheduleUpdate() を呼ぶ。
  // 200ms デバウンスにより複数スケジュールは 1 回の updateAll にコアレッシングされる。
  {
    const editsPerBurst = 20;
    const iterations = 10;
    const doc = await vscode.workspace.openTextDocument({
      content: "const x = 1;\n".repeat(200),
      language: "typescript",
    });
    const editor = await vscode.window.showTextDocument(doc);
    collection.set(doc.uri, makeDiagnostics(200, doc.lineCount));

    let scheduled = 0;
    const convergeTimes: number[] = [];
    counting.reset();

    const result = await measure(
      `load typing-burst (${editsPerBurst} edits/burst)`,
      async () => {
        for (let i = 0; i < editsPerBurst; i++) {
          await editor.edit((b) => b.insert(new vscode.Position(0, 0), "/* */"));
          pipeline.scheduleUpdate();
          scheduled++;
        }
        // バーストの最後の編集から updateAll 完了までを計測する。
        const t0 = performance.now();
        await counting.waitForNext();
        convergeTimes.push(performance.now() - t0);
      },
      { iterations, warmup: 0 },
    );

    const executed = counting.getExecuted();
    const convergeAvg = convergeTimes.reduce((s, v) => s + v, 0) / convergeTimes.length;
    result.extra = {
      scheduled,
      executed,
      coalesced: scheduled - executed,
      convergeAvgMs: convergeAvg,
    };
    results.push(result);
  }

  // --- シナリオ 2: 多数ファイル＋診断チャーン -----------------------------
  // 複数ドキュメントを開き、反復ごとに診断を変化させつつ showTextDocument で
  // アクティブを切替えて updateAll。切替えあたりレイテンシ分布と heapUsed 差分を見る。
  {
    const docs = await loadFixtureDocuments();
    let tick = 0;
    const result = await measure(
      `load multi-file churn (${docs.length} files)`,
      async () => {
        const d = docs[tick % docs.length];
        const count = Math.min(50, d.lineCount);
        collection.set(d.uri, makeDiagnostics(count, d.lineCount, tick));
        const ed = await vscode.window.showTextDocument(d);
        pipeline.updateAll(ed);
        tick++;
      },
      { iterations: 60, warmup: docs.length, measureHeap: true },
    );
    results.push(result);
  }

  // --- シナリオ 3: 巨大ファイル＋連続診断更新 -----------------------------
  // 1 万行ドキュメントで診断セットを毎反復差し替え、updateDiagnosticsOnly を連続実行。
  {
    const lineCount = 10001;
    const doc = await vscode.workspace.openTextDocument({
      content: "\n".repeat(lineCount),
      language: "plaintext",
    });
    const editor = await vscode.window.showTextDocument(doc);
    let tick = 0;
    const result = await measure(
      `load huge-file diagnostic churn (5000 diag)`,
      () => {
        collection.set(doc.uri, makeDiagnostics(5000, lineCount, tick));
        pipeline.updateDiagnosticsOnly(editor);
        tick++;
      },
      { iterations: 50, warmup: 5, measureHeap: true },
    );
    results.push(result);
  }

  collection.dispose();
  pipeline.dispose();
  realBetter.dispose();
  gutters.dispose();
  diagLine.dispose();
  printResults(results, "load");
}
