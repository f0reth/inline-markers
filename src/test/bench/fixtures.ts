import * as fs from "node:fs";
import * as path from "node:path";

// vscode 非依存の入力データ生成。ベンチのバンドルはすべて dist/test/bench/ に出力され、
// esbuild.js --bench が fixtures/ を同じ場所へコピーする。
export const FIXTURE_DIR = path.join(__dirname, "fixtures");
export const PROJECT_ROOT = path.resolve(__dirname, "../../..");

let fixtureLines: string[] | undefined;

export function readFixtureTexts(): string[] {
  return fs
    .readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith(".ts"))
    .toSorted()
    .map((f) => fs.readFileSync(path.join(FIXTURE_DIR, f), "utf8"));
}

// 実コードに近いソース（タグ付きの行コメント・JSDoc・ブロックコメントを含む fixture）を
// 連結して繰り返し、ちょうど lineCount 行にする。
export function makeRealisticSource(lineCount: number): string {
  fixtureLines ??= readFixtureTexts().join("\n").split(/\r?\n/);
  const lines = fixtureLines;
  return Array.from({ length: lineCount }, (_, i) => lines[i % lines.length]).join("\n");
}
