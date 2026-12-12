import * as assert from "node:assert";

import * as vscode from "vscode";

import { applyShift, createBookmarkManager } from "../bookmark";
import { Bookmark } from "../types";

function makeContext() {
  const store = new Map<string, unknown>();
  return {
    asAbsolutePath: (p: string) => p,
    workspaceState: {
      keys: (): readonly string[] => [...store.keys()],
      get: <T>(key: string, defaultValue?: T): T => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        return (store.has(key) ? store.get(key) : defaultValue) as T;
      },
      update: (key: string, value: unknown): Thenable<void> => {
        store.set(key, value);
        return Promise.resolve();
      },
    },
  };
}

function makeManager(ctx: ReturnType<typeof makeContext>) {
  return createBookmarkManager(ctx, { getActiveEditor: () => vscode.window.activeTextEditor });
}

const URI_A = "file:///workspace/a.ts";
const URI_B = "file:///workspace/b.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

suite("BookmarkManager — toggle", () => {
  test("toggle adds a bookmark on first call", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 5);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].uri, URI_A);
    assert.strictEqual(stored[0].line, 5);
    mgr.dispose();
  });

  test("toggle removes an existing bookmark on second call", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 5);
    await mgr.toggle(URI_A, 5);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 0);
    mgr.dispose();
  });

  test("toggle on different lines creates independent bookmarks", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 3);
    await mgr.toggle(URI_A, 10);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 2);
    mgr.dispose();
  });

  test("toggle on different URIs creates independent bookmarks", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 0);
    await mgr.toggle(URI_B, 0);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 2);
    mgr.dispose();
  });

  test("toggling a bookmark in file A does not affect file B", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 1);
    await mgr.toggle(URI_B, 1);
    await mgr.toggle(URI_A, 1);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].uri, URI_B);
    mgr.dispose();
  });
});

suite("BookmarkManager — clearAll", () => {
  test("clearAll removes all bookmarks across files", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 0);
    await mgr.toggle(URI_B, 5);
    await mgr.clearAll();
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 0);
    mgr.dispose();
  });

  test("clearAll on empty store does not throw", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await assert.doesNotReject(() => mgr.clearAll());
    mgr.dispose();
  });
});

suite("BookmarkManager — clearFile", () => {
  test("clearFile removes only bookmarks for the target URI", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 1);
    await mgr.toggle(URI_A, 2);
    await mgr.toggle(URI_B, 3);
    await mgr.clearFile(URI_A);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].uri, URI_B);
    mgr.dispose();
  });
});

suite("BookmarkManager — deleteBookmark", () => {
  test("deleteBookmark removes a single bookmark", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 5);
    await mgr.toggle(URI_A, 10);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    await mgr.deleteBookmark(stored[0]);
    const after = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(after.length, 1);
    mgr.dispose();
  });
});

suite("BookmarkManager — getBookmarkedLines", () => {
  test("getBookmarkedLines returns Set of lines for a URI", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 3);
    await mgr.toggle(URI_A, 7);
    const lines = mgr.getBookmarkedLines(vscode.Uri.parse(URI_A));
    assert.ok(lines.has(3));
    assert.ok(lines.has(7));
    assert.strictEqual(lines.size, 2);
    mgr.dispose();
  });

  test("getBookmarkedLines returns empty set for URI with no bookmarks", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const lines = mgr.getBookmarkedLines(vscode.Uri.parse(URI_A));
    assert.strictEqual(lines.size, 0);
    mgr.dispose();
  });

  test("getBookmarksForUri returns only that file's bookmarks", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_A, 3);
    await mgr.toggle(URI_B, 1);
    await mgr.toggle(URI_A, 7);
    assert.deepStrictEqual(
      mgr.getBookmarksForUri(URI_A).map((b) => b.line),
      [3, 7],
    );
    assert.deepStrictEqual(mgr.getBookmarksForUri("file:///workspace/none.ts"), []);
    mgr.dispose();
  });

  test("getBookmarkedLines excludes bookmarks from other URIs", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    await mgr.toggle(URI_B, 10);
    const lines = mgr.getBookmarkedLines(vscode.Uri.parse(URI_A));
    assert.strictEqual(lines.size, 0);
    mgr.dispose();
  });
});

suite("BookmarkManager — persisted state load", () => {
  test("loads existing bookmarks from workspaceState on creation", () => {
    const ctx = makeContext();
    const seeded: Bookmark[] = [
      { uri: URI_A, line: 2 },
      { uri: URI_B, line: 9 },
    ];
    void ctx.workspaceState.update("inline-markers.bookmarks", seeded);

    const mgr = makeManager(ctx);
    assert.deepStrictEqual(mgr.getBookmarks(), seeded);
    // the per-uri index is rebuilt from the loaded state
    assert.ok(mgr.getBookmarkedLines(vscode.Uri.parse(URI_A)).has(2));
    assert.ok(mgr.getBookmarkedLines(vscode.Uri.parse(URI_B)).has(9));
    mgr.dispose();
  });

  test("defaults to an empty list when nothing is persisted", () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    assert.deepStrictEqual(mgr.getBookmarks(), []);
    mgr.dispose();
  });
});

suite("BookmarkManager — navigation with active editor", () => {
  // Opens a fresh in-memory document as the active editor; navigate* reads the cursor of the
  // editor it is given and jumps via window.showTextDocument(uri, {selection}).
  async function openActive(lineCount: number) {
    const content = Array.from({ length: lineCount }, (_, i) => `line ${i}`).join("\n");
    const doc = await vscode.workspace.openTextDocument({ content, language: "typescript" });
    const editor = await vscode.window.showTextDocument(doc);
    return { doc, editor };
  }

  function setCursor(editor: vscode.TextEditor, line: number) {
    editor.selection = new vscode.Selection(line, 0, line, 0);
  }

  async function activeLine(expected: number): Promise<number> {
    // jump() fires showTextDocument without awaiting, so poll until the selection
    // reaches the expected line (a fixed delay is flaky on slow CI runners)
    const current = () => vscode.window.activeTextEditor!.selection.active;
    const deadline = Date.now() + 2000;
    while (current().line !== expected && Date.now() < deadline) {
      await wait(20);
    }
    return current().line;
  }

  test("navigateNext jumps to the first bookmark below the cursor", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const { doc, editor } = await openActive(10);
    const uri = doc.uri.toString();
    await mgr.toggle(uri, 2);
    await mgr.toggle(uri, 5);
    await mgr.toggle(uri, 8);

    setCursor(editor, 0);
    mgr.navigateNext(editor);
    assert.strictEqual(await activeLine(2), 2);

    setCursor(editor, 2);
    mgr.navigateNext(editor);
    assert.strictEqual(await activeLine(5), 5);
    mgr.dispose();
  });

  test("navigateNext wraps to the first bookmark when past the last", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const { doc, editor } = await openActive(10);
    const uri = doc.uri.toString();
    await mgr.toggle(uri, 2);
    await mgr.toggle(uri, 8);

    setCursor(editor, 8);
    mgr.navigateNext(editor);
    assert.strictEqual(await activeLine(2), 2);
    mgr.dispose();
  });

  test("navigatePrevious jumps to the first bookmark above the cursor", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const { doc, editor } = await openActive(10);
    const uri = doc.uri.toString();
    await mgr.toggle(uri, 2);
    await mgr.toggle(uri, 8);

    setCursor(editor, 9);
    mgr.navigatePrevious(editor);
    assert.strictEqual(await activeLine(8), 8);
    mgr.dispose();
  });

  test("navigatePrevious wraps to the last bookmark when above the first", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const { doc, editor } = await openActive(10);
    const uri = doc.uri.toString();
    await mgr.toggle(uri, 2);
    await mgr.toggle(uri, 8);

    setCursor(editor, 0);
    mgr.navigatePrevious(editor);
    assert.strictEqual(await activeLine(8), 8);
    mgr.dispose();
  });
});

suite("BookmarkManager — API surface", () => {
  test("createBookmarkManager returns expected API surface", () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    assert.strictEqual(typeof mgr.toggle, "function");
    assert.strictEqual(typeof mgr.clearAll, "function");
    assert.strictEqual(typeof mgr.clearFile, "function");
    assert.strictEqual(typeof mgr.deleteBookmark, "function");
    assert.strictEqual(typeof mgr.jump, "function");
    assert.strictEqual(typeof mgr.navigateNext, "function");
    assert.strictEqual(typeof mgr.navigatePrevious, "function");
    assert.strictEqual(typeof mgr.getBookmarkedLines, "function");
    assert.strictEqual(typeof mgr.shiftBookmarks, "function");
    assert.strictEqual(typeof mgr.updateDecorations, "function");
    assert.strictEqual(typeof mgr.dispose, "function");
    assert.strictEqual(typeof mgr.getBookmarks, "function");
    assert.strictEqual(typeof mgr.onDidChange, "function");
    mgr.dispose();
  });

  test("onDidChange fires the uri on a mutation and undefined on clearAll", async () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    const calls: (string | undefined)[] = [];
    mgr.onDidChange((uri) => calls.push(uri));
    await mgr.toggle(URI_A, 1);
    await mgr.clearFile(URI_B);
    await mgr.clearAll();
    assert.deepStrictEqual(calls, [URI_A, URI_B, undefined]);
    mgr.dispose();
  });

  test("dispose does not throw", () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    assert.doesNotThrow(() => mgr.dispose());
  });

  test("dispose can be called twice without error", () => {
    const ctx = makeContext();
    const mgr = makeManager(ctx);
    assert.doesNotThrow(() => {
      mgr.dispose();
      mgr.dispose();
    });
  });
});

type ContentChange = {
  range: { start: { line: number }; end: { line: number } };
  text: string;
};

// minimal stub of TextDocumentChangeEvent: shiftBookmarks only reads contentChanges,
// and applyShift only reads range.start.line / range.end.line / text on each change.
function makeChangeEvent(uriStr: string, changes: ContentChange[]) {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return {
    document: { uri: vscode.Uri.parse(uriStr) },
    contentChanges: changes,
  } as unknown as vscode.TextDocumentChangeEvent;
}

function insertChange(line: number, text: string): ContentChange {
  return { range: { start: { line }, end: { line } }, text };
}

suite("BookmarkManager — shiftBookmarks tree notification", () => {
  test("fires onDidChange for the uri when an insertion shifts a bookmark", async () => {
    const ctx = makeContext();
    const calls: (string | undefined)[] = [];
    const mgr = makeManager(ctx);
    mgr.onDidChange((uri) => calls.push(uri));
    await mgr.toggle(URI_A, 5);
    calls.length = 0; // ignore the immediate toggle notification

    await mgr.shiftBookmarks(URI_A, makeChangeEvent(URI_A, [insertChange(2, "a\nb\nc")]));
    await wait(350);

    assert.deepStrictEqual(calls, [URI_A]);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored[0].line, 7);
    mgr.dispose();
  });

  test("does not notify or rewrite line on a single-line edit (no line change)", async () => {
    const ctx = makeContext();
    const calls: (string | undefined)[] = [];
    const mgr = makeManager(ctx);
    mgr.onDidChange((uri) => calls.push(uri));
    await mgr.toggle(URI_A, 4);
    calls.length = 0;

    await mgr.shiftBookmarks(
      URI_A,
      makeChangeEvent(URI_A, [
        { range: { start: { line: 4 }, end: { line: 4 } }, text: "updated content" },
      ]),
    );
    await wait(350);

    assert.deepStrictEqual(calls, []);
    const stored = ctx.workspaceState.get<Bookmark[]>("inline-markers.bookmarks", []);
    assert.strictEqual(stored[0].line, 4);
    mgr.dispose();
  });

  test("does not notify when the file has no bookmarks", async () => {
    const ctx = makeContext();
    const calls: (string | undefined)[] = [];
    const mgr = makeManager(ctx);
    mgr.onDidChange((uri) => calls.push(uri));
    await mgr.toggle(URI_B, 1);
    calls.length = 0;

    await mgr.shiftBookmarks(URI_A, makeChangeEvent(URI_A, [insertChange(0, "a\nb")]));
    await wait(350);

    assert.deepStrictEqual(calls, []);
    mgr.dispose();
  });

  test("debounces consecutive edits into a single notification per uri", async () => {
    const ctx = makeContext();
    const calls: (string | undefined)[] = [];
    const mgr = makeManager(ctx);
    mgr.onDidChange((uri) => calls.push(uri));
    await mgr.toggle(URI_A, 5);
    calls.length = 0;

    await mgr.shiftBookmarks(URI_A, makeChangeEvent(URI_A, [insertChange(2, "a\nb")]));
    await mgr.shiftBookmarks(URI_A, makeChangeEvent(URI_A, [insertChange(2, "x\ny")]));
    await mgr.shiftBookmarks(URI_A, makeChangeEvent(URI_A, [insertChange(2, "p\nq")]));
    await wait(350);

    assert.deepStrictEqual(calls, [URI_A]);
    mgr.dispose();
  });
});

suite("applyShift — single-line insertions", () => {
  test("inserting lines above a bookmark shifts it down by delta", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 5 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 2 }, end: { line: 2 } }, text: "a\nb\nc" },
    ]);
    assert.strictEqual(result[0].line, 7);
  });

  test("inserting lines below a bookmark does not move it", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 3 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 5 }, end: { line: 5 } }, text: "a\nb" },
    ]);
    assert.strictEqual(result[0].line, 3);
  });

  test("single-line edit on the same line as a bookmark does not remove it", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 4 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 4 }, end: { line: 4 } }, text: "updated content" },
    ]);
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].line, 4);
  });
});

suite("applyShift — multi-line deletions", () => {
  test("deleting lines removes bookmarks in the deleted range", () => {
    const bookmarks: Bookmark[] = [
      { uri: URI_A, line: 2 },
      { uri: URI_A, line: 5 },
      { uri: URI_A, line: 8 },
    ];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 3 }, end: { line: 6 } }, text: "" },
    ]);
    assert.strictEqual(result.length, 2);
    assert.strictEqual(result[0].line, 2);
    assert.strictEqual(result[1].line, 5);
  });

  test("bookmarks below a deletion are shifted up", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 10 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 4 }, end: { line: 7 } }, text: "" },
    ]);
    assert.strictEqual(result[0].line, 7);
  });

  test("bookmark at the start of a multi-line deletion is removed", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 3 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 3 }, end: { line: 5 } }, text: "" },
    ]);
    assert.strictEqual(result.length, 0);
  });

  test("bookmark at the end of a multi-line deletion is removed", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 5 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 3 }, end: { line: 5 } }, text: "" },
    ]);
    assert.strictEqual(result.length, 0);
  });
});

suite("applyShift — multiple changes processed bottom-up", () => {
  test("two insertions are applied independently without interfering", () => {
    const bookmarks: Bookmark[] = [
      { uri: URI_A, line: 2 },
      { uri: URI_A, line: 8 },
    ];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 1 }, end: { line: 1 } }, text: "a\nb" },
      { range: { start: { line: 6 }, end: { line: 6 } }, text: "x\ny" },
    ]);
    assert.strictEqual(result[0].line, 3);
    assert.strictEqual(result[1].line, 10);
  });

  test("empty changes array returns bookmarks unchanged", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 5 }];
    const result = applyShift(bookmarks, []);
    assert.strictEqual(result[0].line, 5);
  });
});

suite("applyShift — edge cases", () => {
  test("empty bookmarks array → returns empty array", () => {
    const result = applyShift(
      [],
      [{ range: { start: { line: 0 }, end: { line: 0 } }, text: "a\nb" }],
    );
    assert.deepStrictEqual(result, []);
  });

  test("bookmark with label retains label after line shift", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 5, label: "my note" }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 2 }, end: { line: 2 } }, text: "a\nb\nc" },
    ]);
    assert.strictEqual(result[0].line, 7);
    assert.strictEqual(result[0].label, "my note");
  });

  test("deletion and insertion in same change set: only deletion affects bookmark between them", () => {
    const bookmarks: Bookmark[] = [{ uri: URI_A, line: 5 }];
    const result = applyShift(bookmarks, [
      { range: { start: { line: 1 }, end: { line: 3 } }, text: "" },
      { range: { start: { line: 8 }, end: { line: 8 } }, text: "a\nb\nc" },
    ]);
    // Bottom-up: insertion at 8 processed first (bookmark at 5 not affected)
    // Then deletion {1-3} shifts bookmark from 5 to 3 (delta = -2)
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].line, 3);
  });
});
