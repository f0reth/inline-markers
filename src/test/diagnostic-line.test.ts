import * as assert from "node:assert";

import * as vscode from "vscode";

import {
  collapseByLine,
  createDiagnosticLine,
  toSingleLine,
  truncateMessage,
} from "../diagnostic-line";

const SETTINGS_ON = {
  showLine: true,
  errorLabelBg: "#ff0000",
  warnLabelBg: "#ffff00",
  errFontColor: "#fff",
  warnFontColor: "#000",
  maxLineLength: 0,
  collapseMode: "concat" as const,
};

suite("DiagnosticLine — truncateMessage", () => {
  test("no truncation when maxLength is 0, negative, or message fits", () => {
    assert.strictEqual(truncateMessage("long message here", 0), "long message here");
    assert.strictEqual(truncateMessage("hello world", -1), "hello world");
    assert.strictEqual(truncateMessage("short", 100), "short");
  });

  test("no truncation when message length equals limit exactly", () => {
    assert.strictEqual(truncateMessage("exact", 5), "exact");
  });

  test("truncates and appends ellipsis when over limit", () => {
    assert.strictEqual(truncateMessage("hello world", 5), "hello...");
    assert.strictEqual(truncateMessage("abcde", 4), "abcd...");
  });

  test("maxLength: 1 truncates all but the first character", () => {
    assert.strictEqual(truncateMessage("hello", 1), "h...");
  });

  test("empty string is unchanged regardless of limit", () => {
    assert.strictEqual(truncateMessage("", 0), "");
    assert.strictEqual(truncateMessage("", 10), "");
  });

  test("unicode multibyte: substring counts code units, not grapheme clusters", () => {
    const emoji = "😀😀😀";
    assert.strictEqual(truncateMessage(emoji, 2), `${emoji.substring(0, 2)}...`);
  });
});

suite("DiagnosticLine — collapseByLine", () => {
  test("single Error on a line passes through unchanged", () => {
    const result = collapseByLine(
      [{ severity: vscode.DiagnosticSeverity.Error, message: "boom", line: 0 }],
      "concat",
    );
    assert.strictEqual(result.size, 1);
    assert.deepStrictEqual(result.get(0), {
      severity: vscode.DiagnosticSeverity.Error,
      message: "boom",
    });
  });

  test("concat joins multiple messages on the same line with ' / ' in input order", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Error, message: "first", line: 2 },
        { severity: vscode.DiagnosticSeverity.Warning, message: "second", line: 2 },
      ],
      "concat",
    );
    assert.strictEqual(result.size, 1);
    assert.deepStrictEqual(result.get(2), {
      severity: vscode.DiagnosticSeverity.Error,
      message: "first / second",
    });
  });

  test("concat severity is the most severe (Error) even when Warning comes first", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Warning, message: "w", line: 0 },
        { severity: vscode.DiagnosticSeverity.Error, message: "e", line: 0 },
      ],
      "concat",
    );
    assert.deepStrictEqual(result.get(0), {
      severity: vscode.DiagnosticSeverity.Error,
      message: "w / e",
    });
  });

  test("highest keeps only the first message at the top severity", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Warning, message: "w1", line: 1 },
        { severity: vscode.DiagnosticSeverity.Error, message: "e1", line: 1 },
        { severity: vscode.DiagnosticSeverity.Error, message: "e2", line: 1 },
      ],
      "highest",
    );
    assert.deepStrictEqual(result.get(1), {
      severity: vscode.DiagnosticSeverity.Error,
      message: "e1",
    });
  });

  test("Info and Hint are dropped from the collapse result", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Information, message: "i", line: 0 },
        { severity: vscode.DiagnosticSeverity.Hint, message: "h", line: 0 },
      ],
      "concat",
    );
    assert.strictEqual(result.size, 0);
  });

  test("Error/Warning collapse drops co-located Info on the same line", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Error, message: "e", line: 0 },
        { severity: vscode.DiagnosticSeverity.Information, message: "i", line: 0 },
      ],
      "concat",
    );
    assert.deepStrictEqual(result.get(0), {
      severity: vscode.DiagnosticSeverity.Error,
      message: "e",
    });
  });

  test("diagnostics on different lines are kept separate", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Error, message: "a", line: 0 },
        { severity: vscode.DiagnosticSeverity.Error, message: "b", line: 3 },
      ],
      "concat",
    );
    assert.strictEqual(result.size, 2);
    assert.strictEqual(result.get(0)?.message, "a");
    assert.strictEqual(result.get(3)?.message, "b");
  });

  test("empty input yields an empty map", () => {
    assert.strictEqual(collapseByLine([], "concat").size, 0);
  });
});

suite("DiagnosticLine — multi-line messages", () => {
  test("toSingleLine joins the lines with single spaces", () => {
    assert.strictEqual(toSingleLine("a  b"), "a  b");
    assert.strictEqual(toSingleLine("\na\r\n  b\n\n c\n"), "a b c");
  });

  test("concat shows every message even when the first one has several lines", async () => {
    const document = await vscode.workspace.openTextDocument({ content: "x" });
    const shown: (string | undefined)[] = [];
    // showForEditor only uses document and setDecorations
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const editor = {
      document,
      setDecorations: (_: unknown, decorations: vscode.DecorationOptions[]) => {
        shown.push(...decorations.map((d) => d.renderOptions?.after?.contentText));
      },
    } as unknown as vscode.TextEditor;
    const dl = createDiagnosticLine();
    dl.updateSettings(SETTINGS_ON);
    const severity = vscode.DiagnosticSeverity.Error;
    dl.updateForTextDocument(document.uri, [
      { severity, message: "first\n  detail", line: 0 },
      { severity, message: "second", line: 0 },
    ]);
    dl.showForEditor(editor);
    assert.deepStrictEqual(shown, ["\u00a0first detail / second\u00a0"]);
    dl.dispose();
  });
});

suite("DiagnosticLine — lifecycle", () => {
  test("createDiagnosticLine returns expected API surface", () => {
    const dl = createDiagnosticLine();
    assert.strictEqual(typeof dl.updateSettings, "function");
    assert.strictEqual(typeof dl.updateForTextDocument, "function");
    assert.strictEqual(typeof dl.showForEditor, "function");
    assert.strictEqual(typeof dl.removeForTextDocument, "function");
    assert.strictEqual(typeof dl.dispose, "function");
    dl.dispose();
  });

  async function openEditor(content: string) {
    const doc = await vscode.workspace.openTextDocument({ content, language: "typescript" });
    return vscode.window.showTextDocument(doc);
  }

  // Representative happy path: enable, store mixed-severity diagnostics, render into a real
  // editor, then remove and dispose — exercises every public method end to end.
  test("full update → show → remove cycle with mixed severities does not throw", async () => {
    const dl = createDiagnosticLine();
    const editor = await openEditor("zero\none\ntwo\nthree");
    const { uri } = editor.document;
    assert.doesNotThrow(() => {
      dl.updateSettings({ ...SETTINGS_ON, maxLineLength: 50 });
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "err",
          line: 0,
        },
        {
          severity: vscode.DiagnosticSeverity.Warning,
          message: "warn",
          line: 1,
        },
        {
          severity: vscode.DiagnosticSeverity.Information,
          message: "info",
          line: 2,
        },
        {
          severity: vscode.DiagnosticSeverity.Hint,
          message: "hint",
          line: 3,
        },
      ]);
      dl.showForEditor(editor);
      dl.removeForTextDocument(uri);
      dl.showForEditor(editor); // after removal
      dl.removeForTextDocument(vscode.Uri.file("/test/never-added.ts")); // untracked
    });
    dl.dispose();
  });

  test("showForEditor is a no-op when showLine is false (default)", async () => {
    const dl = createDiagnosticLine();
    const editor = await openEditor("const x = 1;");
    dl.updateForTextDocument(editor.document.uri, [
      {
        severity: vscode.DiagnosticSeverity.Error,
        message: "error",
        line: 0,
      },
    ]);
    assert.doesNotThrow(() => dl.showForEditor(editor));
    dl.dispose();
  });

  test("updateSettings tolerates showLine transitions and empty color strings", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.updateSettings({ ...SETTINGS_ON, showLine: true });
      dl.updateSettings({ ...SETTINGS_ON, showLine: false });
      dl.updateSettings({
        ...SETTINGS_ON,
        errorLabelBg: "",
        warnLabelBg: "",
        errFontColor: "",
        warnFontColor: "",
      });
    });
    dl.dispose();
  });

  test("dispose is idempotent", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.dispose();
      dl.dispose();
    });
  });

  test("1000 diagnostics in a single updateForTextDocument does not throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/large.ts");
    const opts = Array.from({ length: 1000 }, (_, i) => ({
      severity: vscode.DiagnosticSeverity.Error,
      message: `error ${i}`,
      line: i,
    }));
    assert.doesNotThrow(() => dl.updateForTextDocument(uri, opts));
    dl.dispose();
  });
});

suite("DiagnosticLine — line-end placement invariant", () => {
  test("range built from lineAt().range.end is zero-width", async () => {
    const doc = await vscode.workspace.openTextDocument({
      content: "const x = 1;",
      language: "typescript",
    });
    const lineEnd = doc.lineAt(0).range.end;
    const range = new vscode.Range(lineEnd, lineEnd);
    assert.ok(range.isEmpty, "line-end range should be zero-width");
  });

  test("lineAt().range.end.character matches text length", async () => {
    const text = "let value = 42;";
    const doc = await vscode.workspace.openTextDocument({
      content: text,
      language: "typescript",
    });
    const lineEnd = doc.lineAt(0).range.end;
    assert.strictEqual(lineEnd.character, text.length);
  });

  test("multi-line document: each line end character matches text length", async () => {
    const lines = ["first line", "second line longer"];
    const doc = await vscode.workspace.openTextDocument({
      content: lines.join("\n"),
      language: "typescript",
    });
    for (let i = 0; i < lines.length; i++) {
      const lineEnd = doc.lineAt(i).range.end;
      assert.strictEqual(
        lineEnd.character,
        lines[i].length,
        `line ${i} end character should equal text length`,
      );
      const range = new vscode.Range(lineEnd, lineEnd);
      assert.ok(range.isEmpty, `line ${i} zero-width range should be empty`);
    }
  });
});
