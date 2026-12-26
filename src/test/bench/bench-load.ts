import * as assert from "node:assert";

import * as vscode from "vscode";

import { createBookmarkManager } from "../../bookmark";
import { createBetterComments } from "../../comments";
import { createDiagnosticLine } from "../../diagnostic-line";
import { createDiagnosticPipeline } from "../../diagnostic-pipeline";
import { createGutterDecorators } from "../../gutter";
import { createTextChangeHandler } from "../../text-change-handler";
import { BenchResult, avgOf, printResults, summarize } from "./stats";
import {
  DIAG_LINE_SETTINGS,
  benchContext,
  loadFixtureDocuments,
  makeDiagnostics,
  openRealisticEditor,
} from "./utils";

// workspaceState の代用。update が即座に解決するので、計測にはブックマーク処理の CPU コストだけが乗る。
function createMemoryMemento(): vscode.Memento {
  const store = new Map<string, unknown>();
  return {
    keys: (): readonly string[] => [...store.keys()],
    get: <T>(key: string, defaultValue?: T): T => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      return (store.has(key) ? store.get(key) : defaultValue) as T;
    },
    update: (key: string, value: unknown): Thenable<void> => {
      store.set(key, value);
      return Promise.resolve();
    },
  };
}

// デバウンス後に実行される updateAll の所要時間と回数を、本体コードに計測処理を混ぜずに取る。
// scheduleUpdate のタイマーは getEditors() を呼んでから updateAll を実行し、updateAll は
// showForEditor で終わるので、この 2 点を包んで区間を測る。
function createUpdateProbe(real: ReturnType<typeof createBetterComments>) {
  let executed = 0;
  let startedAt = 0;
  let durations: number[] = [];
  let resolveNext: (() => void) | undefined;

  const better: ReturnType<typeof createBetterComments> = {
    ...real,
    showForEditor: (editor) => {
      real.showForEditor(editor);
      executed++;
      durations.push(performance.now() - startedAt);
      const r = resolveNext;
      resolveNext = undefined;
      r?.();
    },
  };

  return {
    better,
    getEditors: () => {
      startedAt = performance.now();
      return vscode.window.visibleTextEditors;
    },
    getExecuted: () => executed,
    getDurations: () => durations,
    reset: () => {
      executed = 0;
      durations = [];
    },
    // 次回の updateAll 完了（= showForEditor 呼び出し）を待つ Promise を張る。
    waitForNext: () => new Promise<void>((resolve) => (resolveNext = resolve)),
  };
}

export async function runLoadBench() {
  const gutters = createGutterDecorators(benchContext);
  const diagLine = createDiagnosticLine();
  diagLine.updateSettings(DIAG_LINE_SETTINGS);
  const realBetter = createBetterComments();
  const probe = createUpdateProbe(realBetter);
  const bookmarkManager = createBookmarkManager(
    { ...benchContext, workspaceState: createMemoryMemento() },
    { getEditors: () => vscode.window.visibleTextEditors },
  );

  const collection = vscode.languages.createDiagnosticCollection("bench-load");

  const pipeline = createDiagnosticPipeline({
    gutters,
    diagLine,
    better: probe.better,
    getBookmarkedLines: (uri) => bookmarkManager.getBookmarkedLines(uri),
    isGutterEnabled: () => true,
    isDiagLineEnabled: () => true,
    getEditors: probe.getEditors,
  });

  // extension.ts が onDidChangeTextDocument に登録するのと同じハンドラ
  const handleTextChange = createTextChangeHandler({
    pipeline,
    bookmarkManager,
    scheduleUpdate: () => pipeline.scheduleUpdate(),
    getActiveEditor: () => vscode.window.activeTextEditor,
    getEditors: () => vscode.window.visibleTextEditors,
  });

  const results: BenchResult[] = [];

  // --- シナリオ 1: キー入力 ------------------------------------------------
  // 実 TextEditor.edit で連続編集し、1 キーごとのハンドラ所要時間（＝入力のたびに
  // メインスレッドを占有する時間）と、デバウンス後の updateAll 所要時間を分けて取る。
  {
    const editsPerBurst = 20;
    const bursts = 10;
    const editor = await openRealisticEditor(2000);
    const { document: doc } = editor;
    const uriStr = doc.uri.toString();
    collection.set(doc.uri, makeDiagnostics(1000, doc.lineCount));
    for (let line = 0; line < doc.lineCount; line += 10) {
      await bookmarkManager.toggle(uriStr, line);
    }
    pipeline.updateAll(editor); // 入力開始時点の状態（インライン診断表示済み）を作る

    let handlerTimes: number[] = [];
    const sub = vscode.workspace.onDidChangeTextDocument(async (e) => {
      if (e.document !== doc) return;
      const t0 = performance.now();
      await handleTextChange(e);
      handlerTimes.push(performance.now() - t0);
    });

    const typeBursts = async (label: string, text: string) => {
      handlerTimes = [];
      probe.reset();
      for (let b = 0; b < bursts; b++) {
        for (let i = 0; i < editsPerBurst; i++) {
          await editor.edit((eb) => eb.insert(new vscode.Position(100, 0), text));
        }
        await probe.waitForNext();
      }
      // 各バーストがデバウンスで 1 回の updateAll にまとまっていること
      assert.strictEqual(probe.getExecuted(), bursts);
      assert.strictEqual(handlerTimes.length, bursts * editsPerBurst);
      results.push(
        summarize(`load keystroke handler (${label}, 1000 diag, 200 bookmarks)`, handlerTimes),
        summarize(`load debounced updateAll after burst (${label})`, probe.getDurations()),
      );
    };

    // 文字入力: 行番号が変わらない → インライン診断の即時再表示のみ、ブックマーク移動なし
    await typeBursts("char", "x");
    // Enter: 以降の行がずれる → ブックマーク移動 + 永続化 + ガター再描画
    await typeBursts("enter", "\n");

    sub.dispose();
  }

  // --- シナリオ 2: エディタ切替 ----------------------------------------------
  // 実際のファイルを切り替えながら診断を変化させる。showTextDocument の往復（VS Code 側）と、
  // 切替後の updateAll（拡張機能側）を分けて取る。
  {
    const docs = await loadFixtureDocuments();
    const warmup = docs.length;
    const iterations = 60;
    const switchTimes: number[] = [];
    const updateTimes: number[] = [];
    let heapBefore = 0;
    for (let tick = 0; tick < warmup + iterations; tick++) {
      if (tick === warmup) heapBefore = process.memoryUsage().heapUsed;
      const d = docs[tick % docs.length];
      collection.set(d.uri, makeDiagnostics(Math.min(50, d.lineCount), d.lineCount, tick));
      const t0 = performance.now();
      const ed = await vscode.window.showTextDocument(d);
      const t1 = performance.now();
      pipeline.updateAll(ed);
      const t2 = performance.now();
      if (tick >= warmup) {
        switchTimes.push(t1 - t0);
        updateTimes.push(t2 - t1);
      }
    }
    results.push(
      summarize(`load updateAll on editor switch (${docs.length} files)`, updateTimes, {
        showTextDocumentAvgMs: avgOf(switchTimes),
        heapUsedDelta: process.memoryUsage().heapUsed - heapBefore,
      }),
    );
  }

  // --- シナリオ 3: 巨大ファイル＋連続診断更新 -----------------------------
  // 1 万行の文書で毎回内容の違う診断セットに差し替え、updateDiagnosticsOnly を連続実行する。
  // 診断の生成と collection.set は診断を出す側（言語サーバ）のコストなので計測区間から外す。
  {
    const lineCount = 10000;
    const editor = await openRealisticEditor(lineCount);
    const { uri } = editor.document;
    const variants = Array.from({ length: 4 }, (_, v) => makeDiagnostics(5000, lineCount, v * 7));
    const warmup = 5;
    const iterations = 50;
    const times: number[] = [];
    let heapBefore = 0;
    for (let tick = 0; tick < warmup + iterations; tick++) {
      if (tick === warmup) heapBefore = process.memoryUsage().heapUsed;
      collection.set(uri, variants[tick % variants.length]);
      const t0 = performance.now();
      pipeline.updateDiagnosticsOnly(editor);
      if (tick >= warmup) times.push(performance.now() - t0);
    }
    results.push(
      summarize("load huge-file diagnostic churn (5000 diag)", times, {
        heapUsedDelta: process.memoryUsage().heapUsed - heapBefore,
      }),
    );
  }

  collection.dispose();
  pipeline.dispose();
  bookmarkManager.dispose();
  realBetter.dispose();
  gutters.dispose();
  diagLine.dispose();
  printResults(results, "load");
}
