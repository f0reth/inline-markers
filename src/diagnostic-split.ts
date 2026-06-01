import { DiagnosticSeverity } from "vscode";

// 振り分け判定に必要な最小フィールド。呼び出し側は range / message などを
// 追加で載せたオブジェクトを渡し、結果からそのまま取り出して使う。
export interface SplitDiagnosticInput {
  severity: DiagnosticSeverity;
  startLine: number;
}

export interface SplitDiagnosticsResult<T extends SplitDiagnosticInput> {
  // ブックマーク行を除外した、severity 別のガター対象
  gutterBySeverity: Map<DiagnosticSeverity, T[]>;
  // diagLineEnabled かつ startLine が [0, lineCount) のインライン対象（ブックマーク行も含む）
  inline: T[];
}

// 診断をガター用とインライン用に振り分ける純粋関数（VS Code 非依存）。
// ガターはブックマーク行を抑制し、インラインは抑制しない非対称性をここに集約する。
export function splitDiagnostics<T extends SplitDiagnosticInput>(
  diagnostics: T[],
  bookmarkedLines: Set<number>,
  lineCount: number,
  diagLineEnabled: boolean,
): SplitDiagnosticsResult<T> {
  const gutterBySeverity = new Map<DiagnosticSeverity, T[]>([
    [DiagnosticSeverity.Error, []],
    [DiagnosticSeverity.Warning, []],
    [DiagnosticSeverity.Information, []],
    [DiagnosticSeverity.Hint, []],
  ]);
  const inline: T[] = [];

  for (const d of diagnostics) {
    if (!bookmarkedLines.has(d.startLine)) {
      gutterBySeverity.get(d.severity)?.push(d);
    }
    if (diagLineEnabled && d.startLine >= 0 && d.startLine < lineCount) {
      inline.push(d);
    }
  }

  return { gutterBySeverity, inline };
}
