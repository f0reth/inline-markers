import * as fs from "node:fs";
import * as path from "node:path";

import { PROJECT_ROOT } from "./fixtures";

// vscode 非依存の計測・集計・出力。Extension Host 上のベンチと Node 単体のベンチ
// （scanner-runner）の両方から使う。

export interface BenchResult {
  label: string;
  avg: number;
  median: number;
  min: number;
  max: number;
  p95: number;
  iterations: number;
  // レイテンシ以外のスカラ指標（heapUsed 差分・関連レイテンシなど）。Markdown/JSON 出力に反映される。
  extra?: Record<string, number>;
}

export interface MeasureOptions {
  iterations?: number;
  warmup?: number;
  // 計測区間前後の process.memoryUsage().heapUsed 差分を extra.heapUsedDelta に記録する。
  // Extension Host では --expose-gc が使えないため参考値（GC 圧 / リーク傾向の目安）として扱う。
  measureHeap?: boolean;
}

export const avgOf = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;

const fmtExtra = (extra: Record<string, number>, sep: string) =>
  Object.entries(extra)
    .map(([k, v]) => `${k}=${v.toFixed(3)}`)
    .join(sep);

// 収集済みのサンプル（ms）から結果を組み立てる。イベント駆動で計測区間を自前で区切る
// ベンチ（キー入力・エディタ切替など）は measure ではなくこちらを使う。
export function summarize(
  label: string,
  samples: number[],
  extra?: Record<string, number>,
): BenchResult {
  if (samples.length === 0) throw new Error(`[bench] ${label}: no samples collected`);
  const times = samples.toSorted((a, b) => a - b);
  const result: BenchResult = {
    label,
    avg: avgOf(times),
    median: times[Math.floor(times.length / 2)],
    min: times[0],
    max: times[times.length - 1],
    p95: times[Math.min(times.length - 1, Math.floor(times.length * 0.95))],
    iterations: times.length,
  };
  if (extra && Object.keys(extra).length > 0) result.extra = extra;

  const extraStr = result.extra ? ` ${fmtExtra(result.extra, " ")}` : "";
  console.log(
    `[bench] ${label}: avg=${result.avg.toFixed(3)}ms median=${result.median.toFixed(3)}ms min=${result.min.toFixed(3)}ms max=${result.max.toFixed(3)}ms p95=${result.p95.toFixed(3)}ms (${result.iterations} iters)${extraStr}`,
  );
  return result;
}

// NOTE: `setDecorations` 等は fire-and-forget で、実描画はレンダラ側で後続実行される。
// 本ベンチが計測するのは「呼び出しコスト（Extension Host のメインスレッド占有時間）」であり実ペイント時間ではない。
export async function measure(
  label: string,
  fn: () => Promise<void> | void,
  opts: MeasureOptions = {},
): Promise<BenchResult> {
  const iterations = opts.iterations ?? 100;
  const warmup = opts.warmup ?? 10;

  for (let i = 0; i < warmup; i++) await fn();

  // Node 単体ベンチは --expose-gc 付きで起動するので、ケース間の GC 持ち越しを減らせる。
  globalThis.gc?.();
  const heapBefore = opts.measureHeap ? process.memoryUsage().heapUsed : 0;
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }

  const extra = opts.measureHeap
    ? { heapUsedDelta: process.memoryUsage().heapUsed - heapBefore }
    : undefined;
  return summarize(label, times, extra);
}

function buildMarkdown(results: BenchResult[]): string {
  const timestamp = new Date().toISOString();
  const header = `# Benchmark Results\n\n_Generated: ${timestamp}_\n\n`;
  const hasExtra = results.some((r) => r.extra);
  const cols = ["Label", "avg (ms)", "median (ms)", "min (ms)", "max (ms)", "p95 (ms)", "iters"];
  const align = ["---", "---:", "---:", "---:", "---:", "---:", "---:"];
  if (hasExtra) {
    cols.push("extra");
    align.push("---");
  }
  const tableHeader = `| ${cols.join(" | ")} |\n| ${align.join(" | ")} |\n`;
  const rows = results
    .map((r) => {
      const nums = [r.avg, r.median, r.min, r.max, r.p95].map((v) => v.toFixed(3));
      const cells = [r.label, ...nums, String(r.iterations)];
      if (hasExtra) cells.push(r.extra ? fmtExtra(r.extra, "; ") : "");
      return `| ${cells.join(" | ")} |`;
    })
    .join("\n");
  const footnote =
    "\n\n> 計測値は Extension Host メインスレッドの呼び出しコスト（占有時間）。`setDecorations` 等の実描画は" +
    "fire-and-forget でレンダラ側で後続実行されるため含まれない。絶対値はマシン依存が大きく、相対比較・分布の参照用。\n";
  return `${header}${tableHeader}${rows}\n${footnote}`;
}

export function printResults(results: BenchResult[], name: string) {
  const COL = 60;
  const heads = ["avg", "median", "min", "max", "p95"].map((h) => `${h}(ms)`.padStart(11));
  console.log("\n=== Benchmark Results ===");
  console.log(`${"Label".padEnd(COL)} ${heads.join(" ")}`);
  console.log("-".repeat(COL + 60));
  for (const r of results) {
    const nums = [r.avg, r.median, r.min, r.max, r.p95].map((v) => v.toFixed(3).padStart(11));
    const extraStr = r.extra ? `  ${fmtExtra(r.extra, "; ")}` : "";
    console.log(`${r.label.padEnd(COL)} ${nums.join(" ")}${extraStr}`);
  }
  console.log("=".repeat(COL + 60));

  const outDir = path.join(PROJECT_ROOT, "bench-results");
  fs.mkdirSync(outDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/:/g, "-").replace(/\..+/, "");
  const baseName = `${timestamp}-${name}`;

  if (process.env["BENCH_JSON"] === "1") {
    const outPath = path.join(outDir, `${baseName}.json`);
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n[bench] Results saved to ${outPath}`);
  }

  const mdPath = path.join(outDir, `${baseName}.md`);
  fs.writeFileSync(mdPath, buildMarkdown(results));
  console.log(`[bench] Markdown results saved to ${mdPath}`);
}
