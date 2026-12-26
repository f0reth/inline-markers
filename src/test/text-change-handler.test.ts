import * as assert from "node:assert";

import * as vscode from "vscode";

import { createTextChangeHandler } from "../text-change-handler";

type Change = { range: vscode.Range; text: string };

const URI = vscode.Uri.parse("untitled:handler-test");

function makeEvent(document: vscode.TextDocument, changes: Change[]) {
  // createTextChangeHandler only reads document and contentChanges[].range/.text
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return { document, contentChanges: changes } as unknown as vscode.TextDocumentChangeEvent;
}

function makeHarness(
  activeDocument: vscode.TextDocument | undefined,
  splitDocument?: vscode.TextDocument,
) {
  const calls = { showLine: 0, schedule: 0, shift: [] as string[], tracked: [] as number[] };
  // the handler only reads editor.document
  const activeEditor = activeDocument
    ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      ({ document: activeDocument } as unknown as vscode.TextEditor)
    : undefined;
  const handler = createTextChangeHandler({
    pipeline: {
      trackEdit: () => {
        calls.tracked.push(calls.showLine);
      },
      showInline: () => {
        calls.showLine++;
      },
    },
    bookmarkManager: {
      shiftBookmarks: (uri) => {
        calls.shift.push(uri);
        return Promise.resolve();
      },
    },
    scheduleUpdate: () => {
      calls.schedule++;
    },
    getActiveEditor: () => activeEditor,
    getEditors: () => [
      ...(activeEditor ? [activeEditor] : []),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      ...(splitDocument ? [{ document: splitDocument } as unknown as vscode.TextEditor] : []),
    ],
  });
  return { calls, handler };
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const doc = { uri: URI } as vscode.TextDocument;
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const otherDoc = { uri: vscode.Uri.parse("untitled:other") } as vscode.TextDocument;

const singleLine = (line: number, text: string): Change => ({
  range: new vscode.Range(line, 0, line, 0),
  text,
});

suite("createTextChangeHandler", () => {
  test("single-line edit on the active document re-shows inline messages and schedules", async () => {
    const { calls, handler } = makeHarness(doc);
    await handler(makeEvent(doc, [singleLine(3, "x")]));
    assert.strictEqual(calls.showLine, 1);
    assert.deepStrictEqual(calls.tracked, [0], "the edit is tracked before the re-show");
    assert.strictEqual(calls.schedule, 1);
    assert.deepStrictEqual(calls.shift, [URI.toString()]);
  });

  test("an edit inserting a newline skips the immediate re-show but still schedules", async () => {
    const { calls, handler } = makeHarness(doc);
    await handler(makeEvent(doc, [singleLine(3, "\n")]));
    assert.strictEqual(calls.showLine, 0);
    assert.strictEqual(calls.schedule, 1);
  });

  test("a multi-line range edit skips the immediate re-show", async () => {
    const { calls, handler } = makeHarness(doc);
    await handler(makeEvent(doc, [{ range: new vscode.Range(1, 0, 4, 0), text: "" }]));
    assert.strictEqual(calls.showLine, 0);
    assert.strictEqual(calls.schedule, 1);
  });

  test("an event without content changes does not re-show", async () => {
    const { calls, handler } = makeHarness(doc);
    await handler(makeEvent(doc, []));
    assert.strictEqual(calls.showLine, 0);
    assert.strictEqual(calls.schedule, 1);
  });

  test("a change in a background document only shifts its bookmarks", async () => {
    const { calls, handler } = makeHarness(doc);
    await handler(makeEvent(otherDoc, [singleLine(0, "x")]));
    assert.strictEqual(calls.showLine, 0);
    assert.strictEqual(calls.schedule, 0);
    assert.strictEqual(calls.tracked.length, 1);
    assert.deepStrictEqual(calls.shift, [otherDoc.uri.toString()]);
  });

  test("a change in a visible inactive document schedules without the immediate re-show", async () => {
    const { calls, handler } = makeHarness(doc, otherDoc);
    await handler(makeEvent(otherDoc, [singleLine(0, "x")]));
    assert.strictEqual(calls.showLine, 0);
    assert.strictEqual(calls.schedule, 1);
  });

  test("with no active editor only bookmarks are shifted", async () => {
    const { calls, handler } = makeHarness(undefined);
    await handler(makeEvent(doc, [singleLine(0, "x")]));
    assert.strictEqual(calls.schedule, 0);
    assert.deepStrictEqual(calls.shift, [URI.toString()]);
  });
});
