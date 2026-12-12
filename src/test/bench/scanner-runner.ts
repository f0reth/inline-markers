import { compileMatcher, scanText } from "../../comment-scanner";
import { DEFAULT_TAGS } from "../../configurations";
import { TagConfig } from "../../types";
import { makeRealisticSource } from "./fixtures";
import { BenchResult, measure, printResults } from "./stats";

// comment-scanner の scanText 単体ベンチ。vscode 非依存なので Extension Host を使わず
// Node 上で実行する（`node --expose-gc dist/test/bench/scanner-runner.js`）。RPC や他拡張の
// 影響がない分、入力形状ごとの差を安定して比較できる。

const lines = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join("\n");

const MANY_TAGS: TagConfig[] = [
  ...DEFAULT_TAGS,
  ...["BUG", "HACK", "NOTE", "XXX", "REVIEW", "OPTIMIZE", "DEPRECATED", "SECURITY", "PERF", "TEMP"]
    .concat(["WIP", "IDEA", "QUESTION", "WARNING", "SAFETY"])
    .map((tag) => ({ tag, color: "#ffffff" })),
];

interface Case {
  label: string;
  text: string;
  tags?: TagConfig[];
  multiline?: boolean;
  iterations?: number;
}

const CASES: Case[] = [
  { label: "realistic source (10000 lines)", text: makeRealisticSource(10000) },
  {
    label: "realistic source (10000 lines, multiline off)",
    text: makeRealisticSource(10000),
    multiline: false,
  },
  {
    label: "realistic source (10000 lines, 20 tags)",
    text: makeRealisticSource(10000),
    tags: MANY_TAGS,
  },
  {
    label: "trailing line comment on every line (10000 lines)",
    text: lines(10000, (i) => `const v${i} = compute(${i}); // TODO: revisit item ${i}`),
  },
  {
    label: "JSDoc blocks (2500 blocks, 10000 lines)",
    text: lines(2500, (i) => `/**\n * TODO: describe item ${i}\n * @param x value\n */`),
  },
  {
    label: "no comments, long lines (1000 lines x ~1000 chars)",
    text: lines(
      1000,
      (i) => `const row${i} = [${Array.from({ length: 250 }, (_, k) => k).join(", ")}];`,
    ),
    iterations: 30,
  },
  {
    // minified bundle: one huge line full of `--`, `#`, `//` (URLs) and /*! */ that the
    // single-line prefix alternation can latch onto
    label: "minified single line (~500 KB)",
    text: Array.from(
      { length: 5000 },
      (_, i) => `function f${i}(a){return a--&&this.#p?"https://x.dev/${i}":a}/*! v${i} */`,
    ).join(""),
    iterations: 30,
  },
];

async function main() {
  const results: BenchResult[] = [];
  for (const c of CASES) {
    const matcher = compileMatcher(c.tags ?? DEFAULT_TAGS);
    const multiline = c.multiline ?? true;
    const matches = scanText(c.text, matcher, multiline).length;
    results.push(
      await measure(
        `scanText ${c.label} [${matches} matches]`,
        () => {
          scanText(c.text, matcher, multiline);
        },
        { iterations: c.iterations ?? 100, warmup: 5 },
      ),
    );
  }
  printResults(results, "scanner");
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
