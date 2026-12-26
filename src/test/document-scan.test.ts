import * as assert from "node:assert";

import * as vscode from "vscode";

import { CommentScanConfig, readCommentScanConfig } from "../comment-config";
import { createBetterComments } from "../comments";
import { scanDocument } from "../document-scan";
import { createMarkersTreeProvider } from "../markers-tree";

function open(content: string) {
  return vscode.workspace.openTextDocument({ content, language: "typescript" });
}

async function edit(doc: vscode.TextDocument, text: string) {
  const change = new vscode.WorkspaceEdit();
  change.insert(doc.uri, new vscode.Position(0, 0), text);
  assert.ok(await vscode.workspace.applyEdit(change));
}

// counts the scans run with config: every scan ends with one failed exec of the single-line regex
function countScans(config: CommentScanConfig) {
  let scans = 0;
  const re = config.matcher.singleLine;
  const exec = re.exec.bind(re);
  re.exec = (text) => {
    const m = exec(text);
    if (!m) scans++;
    return m;
  };
  return () => scans;
}

suite("scanDocument", () => {
  test("reuses the result until the document changes", async () => {
    const config = readCommentScanConfig();
    const doc = await open("// TODO: a");
    const first = scanDocument(doc, config);
    assert.strictEqual(scanDocument(doc, config), first);

    await edit(doc, "// FIXME: b\n");
    const second = scanDocument(doc, config);
    assert.deepStrictEqual(
      second.map((m) => m.message),
      ["b", "a"],
    );

    // undo restores the text under a new version
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("undo");
    assert.deepStrictEqual(scanDocument(doc, config), first);
  });

  test("reads the text without making VS Code keep a copy of it", async () => {
    const doc = await open("// TODO: a\r\nlast line // FIXME: b");
    const ranges: (vscode.Range | undefined)[] = [];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const spy = Object.create(doc, {
      getText: {
        value: (range?: vscode.Range) => {
          ranges.push(range);
          return doc.getText(range);
        },
      },
    }) as vscode.TextDocument;
    const matches = scanDocument(spy, readCommentScanConfig());
    // getText() without a range caches the whole text until the next edit
    assert.strictEqual(ranges.length, 1);
    assert.ok(ranges[0]);
    assert.strictEqual(doc.getText(ranges[0]), doc.getText());
    assert.deepStrictEqual(
      matches.map((m) => m.message),
      ["a", "b"],
    );
  });

  test("a new config or another document with the same text is scanned again", async () => {
    const config = readCommentScanConfig();
    const doc = await open("/*\n * TODO: a\n */");
    const first = scanDocument(doc, config);
    assert.strictEqual(first.length, 1);
    assert.deepStrictEqual(scanDocument(doc, { ...config, multiline: false }), []);
    assert.notStrictEqual(scanDocument(await open(doc.getText()), config), first);
  });

  test("the decorations and the markers tree share one scan per version", async () => {
    const doc = await open("// TODO: shared\n// ! symbol");
    const better = createBetterComments();
    const config = better.getScanConfig();
    const provider = createMarkersTreeProvider({
      getBookmarks: () => [],
      getBookmarksForUri: () => [],
      getScanConfig: better.getScanConfig,
      findFiles: () => Promise.resolve([doc.uri]),
    });
    const refreshed = new Promise<void>((resolve) => {
      const sub = provider.onDidChangeTreeData(() => {
        sub.dispose();
        resolve();
      });
    });
    const labels = () =>
      provider
        .getChildren(provider.getChildren()[1])
        .flatMap((file) => provider.getChildren(file))
        .map((item) => item.label);

    // createBetterComments already scanned the open documents
    const scans = countScans(config);
    provider.setVisible(true);
    await refreshed;
    assert.strictEqual(scans(), 0);
    assert.deepStrictEqual(labels(), ["L1: shared"]);

    // the tree scans first here, and the decorations reuse its result
    await edit(doc, "// FIXME: unsaved\n");
    await provider.refreshAll();
    better.analyzeDocument(doc);
    assert.strictEqual(scans(), 1);
    assert.deepStrictEqual(labels(), ["L1: unsaved", "L2: shared"]);
    assert.strictEqual(better.getTagMatches(doc.uri).length, 3);
    better.dispose();
  });
});
