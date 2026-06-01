import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

export async function loadFixtureDocuments(): Promise<vscode.TextDocument[]> {
  const fixtureDir = path.join(__dirname, "fixtures");
  const files = fs.readdirSync(fixtureDir).filter((f) => f.endsWith(".ts"));
  return Promise.all(
    files.map((f) => vscode.workspace.openTextDocument(vscode.Uri.file(path.join(fixtureDir, f)))),
  );
}

export interface BenchResult {
  label: string;
  avg: number;
  min: number;
  max: number;
  p95: number;
  iterations: number;
  // レイテンシ以外のスカラ指標（コアレッシング率・heapUsed 差分・実行回数など）。
  // 負荷ベンチで使用し、Markdown/JSON 出力に反映される。
  extra?: Record<string, number>;
}

export interface MeasureOptions {
  iterations?: number;
  warmup?: number;
  // 各反復間で `await setTimeout(0)` を挟みイベントループをフラッシュする。
  // fire-and-forget な `setDecorations` の後続描画が反復をまたいで溜まるのを防ぐ。
  flush?: boolean;
  // 計測区間前後の process.memoryUsage().heapUsed 差分を extra.heapUsedDelta に記録する。
  // `--expose-gc` が無い前提のため参考値（GC 圧 / リーク傾向の目安）として扱う。
  measureHeap?: boolean;
  // レイテンシ以外の指標を結果の extra にマージする。
  extra?: Record<string, number>;
}

const flushEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// NOTE: `setDecorations` 等は fire-and-forget で、実描画はレンダラスレッドで後続実行される。
// 本ベンチが計測するのは「呼び出しコスト（メインスレッド占有時間）」であり実ペイント時間ではない。
// 極小操作は performance.now() の分解能（Electron サンドボックスでは粗い場合あり）に埋もれるため、
// MeasureOptions.iterations で反復数を増やして相対比較する。
export async function measure(
  label: string,
  fn: () => Promise<void> | void,
  opts: number | MeasureOptions = {},
): Promise<BenchResult> {
  const o: MeasureOptions = typeof opts === "number" ? { iterations: opts } : opts;
  const iterations = o.iterations ?? 100;
  const warmup = o.warmup ?? 10;

  for (let i = 0; i < warmup; i++) {
    await fn();
    if (o.flush) await flushEventLoop();
  }

  const heapBefore = o.measureHeap ? process.memoryUsage().heapUsed : 0;
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
    if (o.flush) await flushEventLoop();
  }

  times.sort((a, b) => a - b);
  const avg = times.reduce((s, v) => s + v, 0) / times.length;
  const [min] = times;
  const max = times[times.length - 1];
  const p95 = times[Math.floor(times.length * 0.95)];

  const extra: Record<string, number> = { ...o.extra };
  if (o.measureHeap) {
    extra["heapUsedDelta"] = process.memoryUsage().heapUsed - heapBefore;
  }

  const result: BenchResult = { label, avg, min, max, p95, iterations };
  if (Object.keys(extra).length > 0) result.extra = extra;

  const extraStr =
    result.extra &&
    ` ${Object.entries(result.extra)
      .map(([k, v]) => `${k}=${v.toFixed(3)}`)
      .join(" ")}`;
  console.log(
    `[bench] ${label}: avg=${avg.toFixed(3)}ms min=${min.toFixed(3)}ms max=${max.toFixed(3)}ms p95=${p95.toFixed(3)}ms (${iterations} iters)${extraStr ?? ""}`,
  );
  return result;
}

function formatExtra(extra: BenchResult["extra"]): string {
  if (!extra) return "";
  return Object.entries(extra)
    .map(([k, v]) => `${k}=${v.toFixed(3)}`)
    .join("; ");
}

function buildMarkdown(results: BenchResult[]): string {
  const timestamp = new Date().toISOString();
  const header = `# Benchmark Results\n\n_Generated: ${timestamp}_\n\n`;
  const hasExtra = results.some((r) => r.extra);
  const tableHeader = hasExtra
    ? "| Label | avg (ms) | min (ms) | max (ms) | p95 (ms) | iters | extra |\n" +
      "| --- | ---: | ---: | ---: | ---: | ---: | --- |\n"
    : "| Label | avg (ms) | min (ms) | max (ms) | p95 (ms) | iters |\n" +
      "| --- | ---: | ---: | ---: | ---: | ---: |\n";
  const rows = results
    .map((r) => {
      const base = `| ${r.label} | ${r.avg.toFixed(3)} | ${r.min.toFixed(3)} | ${r.max.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.iterations} |`;
      return hasExtra ? `${base} ${formatExtra(r.extra)} |` : base;
    })
    .join("\n");
  // NOTE: avg/min/max/p95 はメインスレッド上の呼び出しコストの計測値であり、
  // setDecorations の実描画（レンダラスレッド）は含まれない。
  const footnote =
    "\n\n> 計測値はメインスレッドの呼び出しコスト（占有時間）。`setDecorations` 等の実描画は" +
    "fire-and-forget でレンダラスレッドで後続実行されるため含まれない。負荷ベンチの絶対値は" +
    "マシン依存が大きく、相対比較・分布の参照用。\n";
  return `${header}${tableHeader}${rows}\n${footnote}`;
}

export function printResults(results: BenchResult[], name: string) {
  const COL = 52;
  console.log("\n=== Benchmark Results ===");
  console.log(
    `${"Label".padEnd(COL)} ${"avg(ms)".padStart(10)} ${"min(ms)".padStart(10)} ${"max(ms)".padStart(10)} ${"p95(ms)".padStart(10)}`,
  );
  console.log("-".repeat(COL + 44));
  for (const r of results) {
    const extraStr = r.extra ? `  ${formatExtra(r.extra)}` : "";
    console.log(
      `${r.label.padEnd(COL)} ${r.avg.toFixed(3).padStart(10)} ${r.min.toFixed(3).padStart(10)} ${r.max.toFixed(3).padStart(10)} ${r.p95.toFixed(3).padStart(10)}${extraStr}`,
    );
  }
  console.log("=".repeat(COL + 44));

  const projectRoot = path.resolve(__dirname, "../../..");
  const outDir = path.join(projectRoot, "bench-results");
  fs.mkdirSync(outDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/:/g, "-").replace(/\..+/, "");
  const baseName = `${timestamp}-${name}`;

  if (process.env["BENCH_JSON"] === "1") {
    const outPath = path.join(outDir, `${baseName}.json`);
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n[bench] Results saved to ${outPath}`);
  }

  const md = buildMarkdown(results);
  const mdPath = path.join(outDir, `${baseName}.md`);
  fs.writeFileSync(mdPath, md);
  console.log(`[bench] Markdown results saved to ${mdPath}`);
}
