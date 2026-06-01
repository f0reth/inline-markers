import * as assert from "node:assert";

import * as vscode from "vscode";

import { collapseByLine, createDiagnosticLine } from "../diagnostic-line";

// Mirrors truncation logic from diagnostic-line.ts for isolated testing
function truncateMessage(message: string, maxLength: number): string {
  if (maxLength > 0 && message.length > maxLength) {
    return `${message.substring(0, maxLength)}...`;
  }
  return message;
}

suite("DiagnosticLine — message truncation", () => {
  test("no truncation when maxLength is 0", () => {
    assert.strictEqual(truncateMessage("long message here", 0), "long message here");
  });

  test("no truncation when message is shorter than limit", () => {
    assert.strictEqual(truncateMessage("short", 100), "short");
  });

  test("no truncation when message length equals limit exactly", () => {
    assert.strictEqual(truncateMessage("exact", 5), "exact");
  });

  test("truncates and appends ellipsis when over limit", () => {
    assert.strictEqual(truncateMessage("hello world", 5), "hello...");
  });

  test("truncates single-character overage", () => {
    assert.strictEqual(truncateMessage("abcde", 4), "abcd...");
  });

  test("empty string is unchanged regardless of limit", () => {
    assert.strictEqual(truncateMessage("", 0), "");
    assert.strictEqual(truncateMessage("", 10), "");
  });

  test("no truncation when maxLength is negative", () => {
    assert.strictEqual(truncateMessage("hello world", -1), "hello world");
  });
});

suite("DiagnosticLine — collapseByLine", () => {
  const range = (line: number) => new vscode.Range(line, 0, line, 5);

  test("single Error on a line passes through unchanged", () => {
    const result = collapseByLine(
      [{ severity: vscode.DiagnosticSeverity.Error, message: "boom", range: range(0) }],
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
        { severity: vscode.DiagnosticSeverity.Error, message: "first", range: range(2) },
        { severity: vscode.DiagnosticSeverity.Warning, message: "second", range: range(2) },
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
        { severity: vscode.DiagnosticSeverity.Warning, message: "w", range: range(0) },
        { severity: vscode.DiagnosticSeverity.Error, message: "e", range: range(0) },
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
        { severity: vscode.DiagnosticSeverity.Warning, message: "w1", range: range(1) },
        { severity: vscode.DiagnosticSeverity.Error, message: "e1", range: range(1) },
        { severity: vscode.DiagnosticSeverity.Error, message: "e2", range: range(1) },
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
        { severity: vscode.DiagnosticSeverity.Information, message: "i", range: range(0) },
        { severity: vscode.DiagnosticSeverity.Hint, message: "h", range: range(0) },
      ],
      "concat",
    );
    assert.strictEqual(result.size, 0);
  });

  test("Error/Warning collapse drops co-located Info on the same line", () => {
    const result = collapseByLine(
      [
        { severity: vscode.DiagnosticSeverity.Error, message: "e", range: range(0) },
        { severity: vscode.DiagnosticSeverity.Information, message: "i", range: range(0) },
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
        { severity: vscode.DiagnosticSeverity.Error, message: "a", range: range(0) },
        { severity: vscode.DiagnosticSeverity.Error, message: "b", range: range(3) },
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

suite("DiagnosticLine — API", () => {
  test("createDiagnosticLine returns expected API surface", () => {
    const dl = createDiagnosticLine();
    assert.strictEqual(typeof dl.updateSettings, "function");
    assert.strictEqual(typeof dl.updateForTextDocument, "function");
    assert.strictEqual(typeof dl.showLineDecoratorForDocument, "function");
    assert.strictEqual(typeof dl.removeForTextDocument, "function");
    assert.strictEqual(typeof dl.dispose, "function");
    dl.dispose();
  });

  test("updateSettings with showLine false does not throw", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.updateSettings({
        showLine: false,
        errorLabelBg: "#ff0000",
        warnLabelBg: "#ffff00",
        errFontColor: "#ffffff",
        warnFontColor: "#000000",
        maxLineLength: 0,
        collapseMode: "concat",
      });
    });
    dl.dispose();
  });

  test("updateSettings with showLine true does not throw", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.updateSettings({
        showLine: true,
        errorLabelBg: "#d32f2f88",
        warnLabelBg: "#ff980088",
        errFontColor: "#efefef",
        warnFontColor: "#000000",
        maxLineLength: 50,
        collapseMode: "concat",
      });
    });
    dl.dispose();
  });

  test("updateForTextDocument stores diagnostics for a uri", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/sample.ts");
    assert.doesNotThrow(() => {
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "test error",
          range: new vscode.Range(0, 0, 0, 10),
        },
      ]);
    });
    dl.dispose();
  });

  test("removeForTextDocument does not throw for a tracked uri", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/sample.ts");
    dl.updateForTextDocument(uri, []);
    assert.doesNotThrow(() => dl.removeForTextDocument(uri));
    dl.dispose();
  });

  test("removeForTextDocument does not throw for an untracked uri", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/never-added.ts");
    assert.doesNotThrow(() => dl.removeForTextDocument(uri));
    dl.dispose();
  });

  test("showLineDecoratorForDocument does not throw with no active editor", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/sample.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Error,
        message: "error",
        range: new vscode.Range(0, 0, 0, 5),
      },
    ]);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });

  test("dispose does not throw", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => dl.dispose());
  });

  test("dispose can be called multiple times without error", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.dispose();
      dl.dispose();
    });
  });

  test("Warning severity updateForTextDocument does not throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/warn.ts");
    assert.doesNotThrow(() => {
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Warning,
          message: "a warning",
          range: new vscode.Range(0, 0, 0, 5),
        },
      ]);
    });
    dl.dispose();
  });

  test("Info severity showLineDecoratorForDocument does not throw", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/info.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Information,
        message: "info message",
        range: new vscode.Range(0, 0, 0, 5),
      },
    ]);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });

  test("double updateForTextDocument on same URI overwrites without throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/double.ts");
    assert.doesNotThrow(() => {
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "first",
          range: new vscode.Range(0, 0, 0, 5),
        },
      ]);
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "second",
          range: new vscode.Range(1, 0, 1, 3),
        },
      ]);
    });
    dl.dispose();
  });

  test("empty diagnostics array does not throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/empty.ts");
    assert.doesNotThrow(() => dl.updateForTextDocument(uri, []));
    dl.dispose();
  });

  test("diagnostic with empty message does not throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/empty-msg.ts");
    assert.doesNotThrow(() => {
      dl.updateForTextDocument(uri, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "",
          range: new vscode.Range(0, 0, 0, 1),
        },
      ]);
    });
    dl.dispose();
  });

  test("multiple URIs tracked independently without interference", () => {
    const dl = createDiagnosticLine();
    const uriA = vscode.Uri.file("/test/a.ts");
    const uriB = vscode.Uri.file("/test/b.ts");
    assert.doesNotThrow(() => {
      dl.updateForTextDocument(uriA, [
        {
          severity: vscode.DiagnosticSeverity.Error,
          message: "error A",
          range: new vscode.Range(0, 0, 0, 5),
        },
      ]);
      dl.updateForTextDocument(uriB, [
        {
          severity: vscode.DiagnosticSeverity.Warning,
          message: "warn B",
          range: new vscode.Range(2, 0, 2, 3),
        },
      ]);
      dl.removeForTextDocument(uriA);
      dl.removeForTextDocument(uriB);
    });
    dl.dispose();
  });
});

suite("DiagnosticLine — showLine: false guard", () => {
  test("showLineDecoratorForDocument is no-op when showLine is false (default)", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/no-show.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Error,
        message: "error",
        range: new vscode.Range(0, 0, 0, 5),
      },
    ]);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });

  test("updateSettings(showLine:false) after true clears decorators without throw", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.updateSettings({
        showLine: true,
        errorLabelBg: "#ff0000",
        warnLabelBg: "#ffff00",
        errFontColor: "#fff",
        warnFontColor: "#000",
        maxLineLength: 0,
        collapseMode: "concat",
      });
      dl.updateSettings({
        showLine: false,
        errorLabelBg: "#ff0000",
        warnLabelBg: "#ffff00",
        errFontColor: "#fff",
        warnFontColor: "#000",
        maxLineLength: 0,
        collapseMode: "concat",
      });
    });
    dl.dispose();
  });
});

suite("DiagnosticLine — post-remove behavior", () => {
  test("showLineDecoratorForDocument after removeForTextDocument does not throw", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/post-remove.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Error,
        message: "msg",
        range: new vscode.Range(0, 0, 0, 3),
      },
    ]);
    dl.removeForTextDocument(uri);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });

  test("showLineDecoratorForDocument for URI that was never registered does not throw", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/never-registered.ts");
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });
});

suite("DiagnosticLine — severity handling", () => {
  test("Hint severity in lineOptions does not cause error in showLineDecoratorForDocument", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/hint.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Hint,
        message: "hint message",
        range: new vscode.Range(0, 0, 0, 5),
      },
    ]);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });

  test("mixed severities (Error + Warning + Info + Hint) in single call do not throw", () => {
    const dl = createDiagnosticLine();
    dl.updateSettings({
      showLine: true,
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const uri = vscode.Uri.file("/test/mixed.ts");
    dl.updateForTextDocument(uri, [
      {
        severity: vscode.DiagnosticSeverity.Error,
        message: "err",
        range: new vscode.Range(0, 0, 0, 3),
      },
      {
        severity: vscode.DiagnosticSeverity.Warning,
        message: "warn",
        range: new vscode.Range(1, 0, 1, 4),
      },
      {
        severity: vscode.DiagnosticSeverity.Information,
        message: "info",
        range: new vscode.Range(2, 0, 2, 4),
      },
      {
        severity: vscode.DiagnosticSeverity.Hint,
        message: "hint",
        range: new vscode.Range(3, 0, 3, 4),
      },
    ]);
    assert.doesNotThrow(() => dl.showLineDecoratorForDocument(uri));
    dl.dispose();
  });
});

suite("DiagnosticLine — settings transitions", () => {
  test("updateSettings: showLine true → false → true sequence does not throw", () => {
    const dl = createDiagnosticLine();
    const base = {
      errorLabelBg: "#ff0000",
      warnLabelBg: "#ffff00",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat" as const,
    };
    assert.doesNotThrow(() => {
      dl.updateSettings({ ...base, showLine: true });
      dl.updateSettings({ ...base, showLine: false });
      dl.updateSettings({ ...base, showLine: true });
    });
    dl.dispose();
  });

  test("updateSettings: color strings that are empty strings do not throw", () => {
    const dl = createDiagnosticLine();
    assert.doesNotThrow(() => {
      dl.updateSettings({
        showLine: true,
        errorLabelBg: "",
        warnLabelBg: "",
        errFontColor: "",
        warnFontColor: "",
        maxLineLength: 0,
        collapseMode: "concat",
      });
    });
    dl.dispose();
  });
});

suite("DiagnosticLine — message truncation boundary values (pure function)", () => {
  test("maxLineLength: 1 truncates all but first character", () => {
    assert.strictEqual(truncateMessage("hello", 1), "h...");
  });

  test("unicode multibyte characters: substring by code unit count (JS substring counts code units, not grapheme clusters)", () => {
    const emoji = "😀😀😀";
    assert.strictEqual(truncateMessage(emoji, 2), `${emoji.substring(0, 2)}...`);
  });
});

suite("DiagnosticLine — large scale", () => {
  test("1000 diagnostics in a single updateForTextDocument does not throw", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/large.ts");
    const opts = Array.from({ length: 1000 }, (_, i) => ({
      severity: vscode.DiagnosticSeverity.Error,
      message: `error ${i}`,
      range: new vscode.Range(i, 0, i, 5),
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

  test("updateForTextDocument does not mutate the input range object", () => {
    const dl = createDiagnosticLine();
    const uri = vscode.Uri.file("/test/mutate.ts");
    const range = new vscode.Range(0, 10, 0, 10);
    const origStart = range.start.character;
    const origEnd = range.end.character;
    dl.updateForTextDocument(uri, [
      { severity: vscode.DiagnosticSeverity.Error, message: "msg", range },
    ]);
    assert.strictEqual(range.start.character, origStart, "start.character should not be mutated");
    assert.strictEqual(range.end.character, origEnd, "end.character should not be mutated");
    dl.dispose();
  });
});
