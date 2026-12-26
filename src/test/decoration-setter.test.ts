import * as assert from "node:assert";

import * as vscode from "vscode";

import { createBetterComments } from "../comments";
import { Decoration, createDecorationSetter } from "../decoration-setter";
import { createDiagnosticLine } from "../diagnostic-line";
import { createDiagnosticPipeline } from "../diagnostic-pipeline";

type SentCall = {
  type: vscode.TextEditorDecorationType;
  decorations: vscode.DecorationOptions[];
};

// records setDecorations calls; everything under test only uses document and setDecorations
function makeEditor(document: vscode.TextDocument) {
  const calls: SentCall[] = [];
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const editor = {
    document,
    setDecorations: (
      type: vscode.TextEditorDecorationType,
      decorations: vscode.DecorationOptions[],
    ) => {
      calls.push({ type, decorations });
    },
  } as unknown as vscode.TextEditor;
  // non-empty sends since the last take(); empty ones are passed through on purpose
  const take = () => calls.splice(0).filter((c) => c.decorations.length > 0);
  return { editor, calls, take };
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const makeType = () => ({}) as vscode.TextEditorDecorationType;

const deco = (line: number, message = "m", contentText = "c"): Decoration => ({
  range: new vscode.Range(line, 0, line, 1),
  hoverMessage: message,
  renderOptions: { after: { contentText } },
});

suite("createDecorationSetter", () => {
  function setup() {
    const document = { version: 1 };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const doc = document as vscode.TextDocument;
    return { document, doc, set: createDecorationSetter(), type: makeType(), ...makeEditor(doc) };
  }

  test("equal content in a new array is sent once", () => {
    const { set, editor, type, calls } = setup();
    set(editor, type, [deco(1), deco(2)]);
    set(editor, type, [deco(1), deco(2)]);
    assert.strictEqual(calls.length, 1);
  });

  test("a changed range, hover, inline text or count is sent", () => {
    const { set, editor, type, calls } = setup();
    const variants = [
      [deco(1)],
      [deco(2)],
      [deco(2, "hover")],
      [deco(2, "hover", "text")],
      [deco(2, "hover", "text"), deco(3)],
      [deco(2, "hover", "text")],
    ];
    for (const v of variants) set(editor, type, v);
    const sent = (d: Decoration) => ({
      ...d,
      hoverMessage: new vscode.MarkdownString().appendText(d.hoverMessage!),
    });
    assert.deepStrictEqual(
      calls.map((c) => c.decorations),
      variants.map((v) => v.map(sent)),
    );
  });

  test("a hover message is sent as escaped text, and left out when there is none", () => {
    const { set, editor, type, calls } = setup();
    set(editor, type, [deco(1, "*a* `b`"), { range: new vscode.Range(2, 0, 2, 1) }]);
    const [first, second] = calls[0].decorations;
    assert.ok(first.hoverMessage instanceof vscode.MarkdownString);
    assert.match(first.hoverMessage.value, /\\\*a\\\*.*\\`b\\`/);
    assert.ok(!("hoverMessage" in second));
  });

  test("clearing is sent, and the same content is sent again afterwards", () => {
    const { set, editor, type, calls } = setup();
    set(editor, type, [deco(1)]);
    set(editor, type, []);
    set(editor, type, [deco(1)]);
    assert.deepStrictEqual(
      calls.map((c) => c.decorations.length),
      [1, 0, 1],
    );
  });

  test("the same content is sent again after an edit, which may have moved the ranges", () => {
    const { set, editor, type, calls, document } = setup();
    set(editor, type, [deco(1)]);
    document.version++;
    set(editor, type, [deco(1)]);
    assert.strictEqual(calls.length, 2);
  });

  test("split editors and decoration types are tracked separately", () => {
    const { set, editor, type, calls, doc } = setup();
    const split = makeEditor(doc);
    set(editor, type, [deco(1)]);
    set(split.editor, type, [deco(1)]);
    set(editor, makeType(), [deco(1)]);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(split.calls.length, 1);
  });
});

suite("Redraw suppression in the renderers", () => {
  const openDoc = (content: string) =>
    vscode.workspace.openTextDocument({ content, language: "typescript" });

  test("comments: unchanged matches are not resent; recreated decorators are", async () => {
    const bc = createBetterComments();
    const doc = await openDoc("// TODO: one\n// FIXME: two");
    const { editor, take } = makeEditor(doc);

    bc.analyzeDocument(doc);
    bc.showForEditor(editor);
    assert.strictEqual(take().length, 3); // TODO, FIXME and the tag background

    bc.analyzeDocument(doc);
    bc.showForEditor(editor);
    assert.strictEqual(take().length, 0);

    bc.updateSettingsAndRecreate();
    bc.showForEditor(editor);
    // the background type is not recreated, so only the two tag types are drawn again
    assert.strictEqual(take().length, 2);
    bc.dispose();
  });

  test("diagnostic line: unchanged messages are not resent; new text and settings are", async () => {
    const dl = createDiagnosticLine();
    const doc = await openDoc("const x = 1;");
    const { editor, take } = makeEditor(doc);
    const settings = {
      showLine: true,
      errorLabelBg: "#f00",
      warnLabelBg: "#ff0",
      errFontColor: "#fff",
      warnFontColor: "#000",
      maxLineLength: 0,
      collapseMode: "concat" as const,
    };
    const show = (message: string) => {
      dl.updateForTextDocument(doc.uri, [
        { severity: vscode.DiagnosticSeverity.Error, message, line: 0 },
      ]);
      dl.showForEditor(editor);
      return take().length;
    };

    dl.updateSettings(settings);
    assert.strictEqual(show("a"), 1);
    assert.strictEqual(show("a"), 0);
    assert.strictEqual(show("b"), 1);
    dl.updateSettings({ ...settings, errorLabelBg: "#0f0" });
    assert.strictEqual(show("b"), 1);
    dl.dispose();
  });

  function setupPipeline(doc: vscode.TextDocument) {
    const collection = vscode.languages.createDiagnosticCollection("decoration-setter-test");
    const recorder = makeEditor(doc);
    const diagLine = createDiagnosticLine();
    const better = createBetterComments();
    const gutter = makeType();
    const state = { editors: [recorder.editor] };
    const pipeline = createDiagnosticPipeline({
      gutters: {
        bySeverity: new Map([[vscode.DiagnosticSeverity.Error, gutter]]),
        dispose: () => {},
      },
      diagLine,
      better,
      getBookmarkedLines: () => new Set<number>(),
      isGutterEnabled: () => true,
      isDiagLineEnabled: () => false,
      getEditors: () => state.editors,
    });
    // resolves after the 200 ms debounce has had time to fire
    const settle = () => new Promise((resolve) => setTimeout(resolve, 350));
    const addError = () =>
      collection.set(doc.uri, [
        new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), "e", vscode.DiagnosticSeverity.Error),
      ]);
    const dispose = () => {
      pipeline.dispose();
      better.dispose();
      diagLine.dispose();
      collection.dispose();
    };
    return { ...recorder, collection, gutter, pipeline, state, settle, addError, dispose };
  }

  test("pipeline: only diagnostics of a shown document schedule an update", async () => {
    const doc = await openDoc("const x = 1;");
    const { editor, take, gutter, pipeline, state, settle, addError, dispose } = setupPipeline(doc);
    const other = vscode.Uri.file("/test/other.ts");
    addError();

    try {
      pipeline.scheduleDiagnosticsUpdate([other]);
      state.editors = [];
      pipeline.scheduleDiagnosticsUpdate([doc.uri]);
      state.editors = [editor];
      await settle();
      assert.strictEqual(take().length, 0);

      pipeline.scheduleDiagnosticsUpdate([other, doc.uri]);
      pipeline.scheduleDiagnosticsUpdate([other]); // must not cancel the pending update
      await settle();
      assert.deepStrictEqual(
        take().map((c) => c.type),
        [gutter],
      );
    } finally {
      dispose();
    }
  });

  test("pipeline: gutter icons have no hover, as VS Code shows the diagnostic itself", async () => {
    const doc = await openDoc("const x = 1;");
    const { editor, take, pipeline, addError, dispose } = setupPipeline(doc);
    addError();

    try {
      pipeline.updateDiagnosticsOnly(editor);
      const sent = take().flatMap((c) => c.decorations);
      assert.strictEqual(sent.length, 1);
      assert.ok(!("hoverMessage" in sent[0]));
    } finally {
      dispose();
    }
  });

  test("pipeline: every shown editor is updated, not only one", async () => {
    const doc = await openDoc("const x = 1;");
    const { editor, take, pipeline, state, settle, addError, dispose } = setupPipeline(doc);
    const split = makeEditor(doc);
    state.editors = [editor, split.editor];
    addError();

    try {
      pipeline.scheduleDiagnosticsUpdate([doc.uri]);
      await settle();
      assert.ok(take().some((c) => c.decorations.length === 1));
      assert.ok(split.take().some((c) => c.decorations.length === 1));
    } finally {
      dispose();
    }
  });

  test("pipeline: a changed path differing only in non-ASCII case schedules an update", async () => {
    // the pipeline only reads these properties; no file with this name has to exist
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const doc = {
      uri: vscode.Uri.file("/test/\u00c4.ts"),
      version: 1,
      lineCount: 1,
    } as vscode.TextDocument;
    const changed = vscode.Uri.file("/test/\u00e4.ts");
    const { calls, collection, pipeline, settle, addError, dispose } = setupPipeline(doc);
    const sentCounts = () => calls.splice(0).map((c) => c.decorations.length);

    try {
      // stored under doc.uri so that the lookup also works on case-sensitive file systems
      addError();
      pipeline.scheduleDiagnosticsUpdate([changed]);
      await settle();
      assert.deepStrictEqual(sentCounts(), [1]);

      collection.delete(doc.uri);
      pipeline.scheduleDiagnosticsUpdate([changed]);
      await settle();
      assert.deepStrictEqual(sentCounts(), [0]);
    } finally {
      dispose();
    }
  });
});
