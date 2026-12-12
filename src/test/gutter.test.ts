import * as assert from "node:assert";

import * as vscode from "vscode";

import { createGutterDecorators } from "../gutter";

const stubContext = {
  asAbsolutePath: (p: string) => p,
};

suite("GutterDecorators — API", () => {
  const SEVERITIES = [
    vscode.DiagnosticSeverity.Error,
    vscode.DiagnosticSeverity.Warning,
    vscode.DiagnosticSeverity.Information,
    vscode.DiagnosticSeverity.Hint,
  ];

  test("bySeverity holds exactly the 4 severities, in Error → Hint order", () => {
    const gutters = createGutterDecorators(stubContext);
    assert.deepStrictEqual([...gutters.bySeverity.keys()], SEVERITIES);
    assert.strictEqual(typeof gutters.dispose, "function");
    gutters.dispose();
  });

  test("every severity maps to a decoration type (has a dispose method)", () => {
    const gutters = createGutterDecorators(stubContext);
    for (const severity of SEVERITIES) {
      assert.strictEqual(
        typeof gutters.bySeverity.get(severity)?.dispose,
        "function",
        `severity ${severity}`,
      );
    }
    gutters.dispose();
  });

  test("the 4 decoration types are distinct object references", () => {
    const gutters = createGutterDecorators(stubContext);
    assert.strictEqual(new Set(gutters.bySeverity.values()).size, 4);
    gutters.dispose();
  });

  test("dispose() does not throw", () => {
    const gutters = createGutterDecorators(stubContext);
    assert.doesNotThrow(() => gutters.dispose());
  });

  test("dispose() called twice does not throw", () => {
    const gutters = createGutterDecorators(stubContext);
    assert.doesNotThrow(() => {
      gutters.dispose();
      gutters.dispose();
    });
  });

  test("createGutterDecorators calls asAbsolutePath with the 4 expected SVG icon paths", () => {
    const calls: string[] = [];
    const spyContext = {
      asAbsolutePath: (p: string) => {
        calls.push(p);
        return p;
      },
    };
    const gutters = createGutterDecorators(spyContext);
    assert.ok(
      calls.some((p) => p.includes("error.svg")),
      "error.svg should be resolved",
    );
    assert.ok(
      calls.some((p) => p.includes("warn.svg")),
      "warn.svg should be resolved",
    );
    assert.ok(
      calls.some((p) => p.includes("info.svg")),
      "info.svg should be resolved",
    );
    assert.ok(
      calls.some((p) => p.includes("hint.svg")),
      "hint.svg should be resolved",
    );
    gutters.dispose();
  });
});
