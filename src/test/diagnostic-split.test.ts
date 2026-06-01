import * as assert from "node:assert";

import { DiagnosticSeverity } from "vscode";

import { SplitDiagnosticInput, splitDiagnostics } from "../diagnostic-split";

interface Item extends SplitDiagnosticInput {
  message: string;
}

function item(severity: DiagnosticSeverity, startLine: number, message = ""): Item {
  return { severity, startLine, message };
}

const lines = (...ns: number[]) => new Set(ns);

suite("splitDiagnostics — gutter suppression on bookmarked lines", () => {
  test("excludes bookmarked-line diagnostics from gutter, keeps others", () => {
    const diags = [
      item(DiagnosticSeverity.Error, 3, "on bookmark"),
      item(DiagnosticSeverity.Error, 7, "off bookmark"),
    ];
    const { gutterBySeverity } = splitDiagnostics(diags, lines(3), 10, false);
    const errors = gutterBySeverity.get(DiagnosticSeverity.Error)!;
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0].startLine, 7);
  });

  test("includes all diagnostics in gutter when no lines are bookmarked", () => {
    const diags = [item(DiagnosticSeverity.Warning, 1), item(DiagnosticSeverity.Warning, 2)];
    const { gutterBySeverity } = splitDiagnostics(diags, lines(), 10, false);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Warning)!.length, 2);
  });
});

suite("splitDiagnostics — inline asymmetry", () => {
  test("a bookmarked-line diagnostic is suppressed from gutter but kept inline", () => {
    const diags = [item(DiagnosticSeverity.Error, 3, "msg")];
    const { gutterBySeverity, inline } = splitDiagnostics(diags, lines(3), 10, true);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Error)!.length, 0);
    assert.strictEqual(inline.length, 1);
    assert.strictEqual(inline[0].startLine, 3);
  });

  test("inline is empty when diagLineEnabled is false", () => {
    const diags = [item(DiagnosticSeverity.Error, 3), item(DiagnosticSeverity.Warning, 5)];
    const { inline } = splitDiagnostics(diags, lines(), 10, false);
    assert.strictEqual(inline.length, 0);
  });
});

suite("splitDiagnostics — inline line-range bounds", () => {
  test("excludes diagnostics with startLine >= lineCount from inline", () => {
    const diags = [item(DiagnosticSeverity.Error, 10), item(DiagnosticSeverity.Error, 4)];
    const { inline } = splitDiagnostics(diags, lines(), 10, true);
    assert.strictEqual(inline.length, 1);
    assert.strictEqual(inline[0].startLine, 4);
  });

  test("excludes diagnostics with negative startLine from inline", () => {
    const diags = [item(DiagnosticSeverity.Error, -1), item(DiagnosticSeverity.Error, 0)];
    const { inline } = splitDiagnostics(diags, lines(), 10, true);
    assert.strictEqual(inline.length, 1);
    assert.strictEqual(inline[0].startLine, 0);
  });

  test("out-of-range diagnostics are still eligible for the gutter", () => {
    const diags = [item(DiagnosticSeverity.Error, 99)];
    const { gutterBySeverity, inline } = splitDiagnostics(diags, lines(), 10, true);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Error)!.length, 1);
    assert.strictEqual(inline.length, 0);
  });
});

suite("splitDiagnostics — multiple severities", () => {
  test("routes each severity into its own gutter bucket", () => {
    const diags = [
      item(DiagnosticSeverity.Error, 0),
      item(DiagnosticSeverity.Warning, 1),
      item(DiagnosticSeverity.Information, 2),
      item(DiagnosticSeverity.Hint, 3),
      item(DiagnosticSeverity.Error, 4),
    ];
    const { gutterBySeverity } = splitDiagnostics(diags, lines(), 10, false);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Error)!.length, 2);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Warning)!.length, 1);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Information)!.length, 1);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Hint)!.length, 1);
  });

  test("always exposes all four severity buckets, even when empty", () => {
    const { gutterBySeverity } = splitDiagnostics([] as Item[], lines(), 10, false);
    assert.strictEqual(gutterBySeverity.size, 4);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Error)!.length, 0);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Warning)!.length, 0);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Information)!.length, 0);
    assert.strictEqual(gutterBySeverity.get(DiagnosticSeverity.Hint)!.length, 0);
  });
});
