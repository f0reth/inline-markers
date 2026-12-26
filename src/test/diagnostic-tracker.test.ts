import * as assert from "node:assert";

import * as vscode from "vscode";

import { createBetterComments } from "../comments";
import { createDiagnosticLine } from "../diagnostic-line";
import { createDiagnosticPipeline } from "../diagnostic-pipeline";
import { createDiagnosticTracker, createRangeShifter } from "../diagnostic-tracker";
import { createTextChangeHandler } from "../text-change-handler";

type Coords = [number, number, number, number];
type Edit = [...Coords, string];

function shift(range: Coords, ...edits: Edit[]): Coords | undefined {
  const r = createRangeShifter(
    edits.map(([a, b, c, d, text]) => ({ range: new vscode.Range(a, b, c, d), text })),
  )(new vscode.Range(...range));
  return r && [r.start.line, r.start.character, r.end.line, r.end.character];
}

suite("createRangeShifter", () => {
  test("follows line breaks added and removed above", () => {
    assert.deepStrictEqual(shift([2, 0, 2, 3], [0, 1, 0, 1, "\r\n"]), [3, 0, 3, 3]);
    assert.deepStrictEqual(shift([2, 0, 2, 3], [0, 0, 1, 0, ""]), [1, 0, 1, 3]);
    assert.deepStrictEqual(shift([2, 0, 2, 3], [1, 4, 2, 0, ""]), [1, 4, 1, 7]);
  });

  test("a line split before the range moves it, a split after it does not", () => {
    assert.deepStrictEqual(shift([2, 4, 2, 7], [2, 4, 2, 4, "\n  "]), [3, 2, 3, 5]);
    assert.deepStrictEqual(shift([2, 4, 2, 7], [2, 7, 2, 7, "\n"]), [2, 4, 2, 7]);
  });

  test("edits within the range", () => {
    assert.deepStrictEqual(shift([2, 4, 2, 7], [2, 5, 2, 5, "ab"]), [2, 4, 2, 9]);
    assert.deepStrictEqual(shift([2, 4, 2, 7], [2, 4, 2, 7, "x"]), [2, 4, 2, 5]);
    assert.deepStrictEqual(shift([2, 4, 2, 4], [2, 4, 2, 4, "x"]), [2, 5, 2, 5]);
  });

  test("a change overlapping one end cuts the range there", () => {
    assert.deepStrictEqual(shift([2, 4, 2, 8], [1, 1, 2, 6, "x"]), [1, 2, 1, 4]);
    assert.deepStrictEqual(shift([2, 4, 2, 8], [2, 6, 3, 0, "x"]), [2, 4, 2, 6]);
  });

  test("a multi-line change replacing the range gives no position", () => {
    assert.strictEqual(shift([2, 0, 2, 3], [2, 0, 3, 0, ""]), undefined);
  });

  test("several changes refer to the text before the event, in any order", () => {
    const edits: Edit[] = [
      [0, 0, 0, 0, "a\n"],
      [1, 0, 1, 0, "b\nc\n"],
      [5, 0, 5, 0, "d\n"],
    ];
    assert.deepStrictEqual(shift([2, 1, 2, 3], ...edits), [5, 1, 5, 3]);
    assert.deepStrictEqual(shift([2, 1, 2, 3], ...edits.toReversed()), [5, 1, 5, 3]);
  });
});

suite("diagnostics while editing", () => {
  async function setup(content: string, range: vscode.Range) {
    const document = await vscode.workspace.openTextDocument({ content });
    // not through an editor: one left open could take the focus from the other tests
    const insert = async (line: number, character: number, text: string) => {
      const change = new vscode.WorkspaceEdit();
      change.insert(document.uri, new vscode.Position(line, character), text);
      assert.ok(await vscode.workspace.applyEdit(change));
    };
    const collection = vscode.languages.createDiagnosticCollection("tracker-test");
    const report = (r: vscode.Range) =>
      collection.set(document.uri, [
        new vscode.Diagnostic(r, "err", vscode.DiagnosticSeverity.Error),
      ]);
    report(range);
    return { document, insert, collection, report };
  }

  test("tracks edits until the diagnostic is reported again", async () => {
    const { document, insert, collection, report } = await setup(
      "a\nb\nBAD\nd",
      new vscode.Range(2, 0, 2, 3),
    );
    const tracker = createDiagnosticTracker();
    const sub = vscode.workspace.onDidChangeTextDocument((e) => tracker.applyEdit(e));
    const lines = () => tracker.read(document).map((d) => d.range.start.line);
    try {
      assert.deepStrictEqual(lines(), [2]);
      await insert(0, 1, "\n");
      assert.deepStrictEqual(lines(), [3]);
      await insert(0, 1, "\n");
      assert.deepStrictEqual(lines(), [4]);
      report(new vscode.Range(4, 0, 4, 3));
      assert.deepStrictEqual(lines(), [4], "a new report must not be shifted again");
    } finally {
      sub.dispose();
      collection.dispose();
    }
  });

  test("Enter followed by typing keeps the message and the icon on their line", async () => {
    const { document, insert, collection } = await setup(
      "a\nb\nBAD\nd",
      new vscode.Range(2, 0, 2, 3),
    );
    const gutterType = vscode.window.createTextEditorDecorationType({});
    const drawn: { gutter: boolean; text: string }[] = [];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const recorder = {
      document,
      setDecorations: (
        type: vscode.TextEditorDecorationType,
        decorations: vscode.DecorationOptions[],
      ) => {
        for (const d of decorations) {
          const { text } = document.lineAt(d.range.start.line);
          drawn.push({ gutter: type === gutterType, text });
        }
      },
    } as unknown as vscode.TextEditor;
    const diagLine = createDiagnosticLine();
    diagLine.updateSettings({
      showLine: true,
      errorLabelBg: "",
      warnLabelBg: "",
      errFontColor: "",
      warnFontColor: "",
      maxLineLength: 0,
      collapseMode: "concat",
    });
    const better = createBetterComments();
    const pipeline = createDiagnosticPipeline({
      gutters: {
        bySeverity: new Map([[vscode.DiagnosticSeverity.Error, gutterType]]),
        dispose: () => {},
      },
      diagLine,
      better,
      getBookmarkedLines: () => new Set<number>(),
      isGutterEnabled: () => true,
      isDiagLineEnabled: () => true,
      getEditors: () => [recorder],
    });
    const handler = createTextChangeHandler({
      pipeline,
      bookmarkManager: { shiftBookmarks: () => Promise.resolve() },
      scheduleUpdate: () => {},
      getActiveEditor: () => recorder,
      getEditors: () => [recorder],
    });
    const sub = vscode.workspace.onDidChangeTextDocument((e) => void handler(e));
    try {
      pipeline.updateDiagnosticsOnly(recorder);
      drawn.length = 0;
      await insert(0, 1, "\n");
      await insert(1, 0, "x");
      assert.deepStrictEqual(drawn, [{ gutter: false, text: "BAD" }]);
      drawn.length = 0;
      pipeline.updateDiagnosticsOnly(recorder);
      assert.ok(drawn.some((d) => d.gutter));
      assert.ok(drawn.every((d) => d.text === "BAD"));
    } finally {
      sub.dispose();
      pipeline.dispose();
      better.dispose();
      diagLine.dispose();
      gutterType.dispose();
      collection.dispose();
    }
  });
});
