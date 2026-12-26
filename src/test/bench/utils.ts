import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

import { IDiagnosticLineSettings } from "../../diagnostic-line";
import { FIXTURE_DIR, PROJECT_ROOT, makeRealisticSource } from "./fixtures";

// Extension Host 上のベンチ用ヘルパ。ベンチはスタブ拡張をホストにして本体を読み込まずに
// 実行するので（.vscode-test.mjs の bench ラベル）、アイコン等のパスはプロジェクトルートから解決する。
export const benchContext = {
  asAbsolutePath: (p: string) => path.join(PROJECT_ROOT, p),
};

// package.json の既定値と同じ設定
export const DIAG_LINE_SETTINGS: IDiagnosticLineSettings = {
  showLine: true,
  errorLabelBg: "#d32f2f88",
  warnLabelBg: "#ff980088",
  errFontColor: "#efefef",
  warnFontColor: "#000000",
  maxLineLength: 120,
  collapseMode: "concat",
};

const SEVERITIES = [
  vscode.DiagnosticSeverity.Error,
  vscode.DiagnosticSeverity.Warning,
  vscode.DiagnosticSeverity.Information,
  vscode.DiagnosticSeverity.Hint,
];

// offset を変えると内容（行・メッセージ）が変わり、診断セットのチャーンを模せる。
export function makeDiagnostics(count: number, lineCount: number, offset = 0): vscode.Diagnostic[] {
  return Array.from({ length: count }, (_, i) => {
    const line = (i + offset) % lineCount;
    return new vscode.Diagnostic(
      new vscode.Range(line, 0, line, 1),
      `Diagnostic #${i} (rev ${offset})`,
      SEVERITIES[i % SEVERITIES.length],
    );
  });
}

export async function loadFixtureDocuments(): Promise<vscode.TextDocument[]> {
  const files = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".ts"));
  return Promise.all(
    files.map((f) => vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURE_DIR, f)))),
  );
}

// タグ付きコメントを含む実コード相当の TypeScript 文書を開いてアクティブにする。
export async function openRealisticEditor(lineCount: number): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument({
    content: makeRealisticSource(lineCount),
    language: "typescript",
  });
  return vscode.window.showTextDocument(doc);
}

// 呼び出しごとに別の文書として扱われるラッパー。解析結果の再利用（document-scan.ts）は
// 文書インスタンス単位で判定されるため、内容は同じまま毎回走査させて解析コストを計測できる。
export function asFreshDocument(doc: vscode.TextDocument): vscode.TextDocument {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return Object.create(doc) as vscode.TextDocument;
}

// 呼び出しごとに別のエディタ・別の文書として扱われるラッパー。同一内容の再送の省略
// （decoration-setter.ts）はエディタ単位で判定されるため、描画先は同じまま毎回再送させて
// 送信コストを計測できる。
export function asFreshEditor(editor: vscode.TextEditor): vscode.TextEditor {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return {
    document: asFreshDocument(editor.document),
    setDecorations: editor.setDecorations.bind(editor),
  } as unknown as vscode.TextEditor;
}
