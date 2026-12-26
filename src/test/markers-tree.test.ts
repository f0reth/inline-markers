import * as assert from "node:assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as vscode from "vscode";

import { readCommentScanConfig } from "../comment-config";
import {
  CommentEntry,
  MarkerFileTreeItem,
  createBookmarkItemTreeItem,
  createCommentItemTreeItem,
  createMarkerFileTreeItem,
  createMarkersTreeProvider,
  createPlaceholderTreeItem,
  createSectionTreeItem,
} from "../markers-tree";
import { Bookmark } from "../types";
import { retainedBytes } from "./heap";

type Provider = ReturnType<typeof createMarkersTreeProvider>;

// bms is read on every call, so a test may push to it after creating the provider
function makeProvider(bms: Bookmark[] = []): Provider {
  return createMarkersTreeProvider({
    getBookmarks: () => bms,
    getBookmarksForUri: (uri) => bms.filter((b) => b.uri === uri),
    getScanConfig: readCommentScanConfig,
  });
}

function waitForRefresh(provider: Provider): Promise<void> {
  return new Promise((resolve) => {
    const d = provider.onDidChangeTreeData(() => {
      d.dispose();
      resolve();
    });
  });
}

suite("markers-tree — tree item factories", () => {
  test("SectionTreeItem: sectionId and Expanded state", () => {
    const item = createSectionTreeItem("Bookmarks", "bookmarks");
    assert.strictEqual(item.kind, "section");
    assert.strictEqual(item.sectionId, "bookmarks");
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
  });

  test("PlaceholderTreeItem: None collapsible state", () => {
    const item = createPlaceholderTreeItem("No bookmarks");
    assert.strictEqual(item.kind, "placeholder");
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
  });

  test("MarkerFileTreeItem(bookmarks/comments): contextValue", () => {
    assert.strictEqual(
      createMarkerFileTreeItem("file:///test.ts", "test.ts", "bookmarks").contextValue,
      "bookmarkFile",
    );
    assert.strictEqual(
      createMarkerFileTreeItem("file:///test.ts", "test.ts", "comments").contextValue,
      "commentFile",
    );
  });

  test("MarkerFileTreeItem: iconPath is ThemeIcon.File and command opens the file", () => {
    const item = createMarkerFileTreeItem("file:///test.ts", "test.ts", "bookmarks");
    assert.strictEqual(item.iconPath, vscode.ThemeIcon.File);
    assert.strictEqual(item.command?.command, "vscode.open");
  });

  test("BookmarkItemTreeItem: preserves bookmark, contextValue, jump command", () => {
    const bm: Bookmark = { uri: "file:///test.ts", line: 5 };
    const item = createBookmarkItemTreeItem(bm, "L6: test");
    assert.strictEqual(item.kind, "bookmarkItem");
    assert.deepStrictEqual(item.bookmark, bm);
    assert.strictEqual(item.contextValue, "bookmarkItem");
    assert.strictEqual(item.command?.command, "inline-markers.bookmark._jump");
  });

  test("CommentItemTreeItem: FIX*/BUG* tags get the warning icon", () => {
    for (const tag of ["FIXME", "FIX", "BUG"]) {
      const entry: CommentEntry = { tag, message: "broken", line: 0 };
      const item = createCommentItemTreeItem(entry, "file:///test.ts", "L1: broken");
      assert.strictEqual(item.kind, "commentItem");
      assert.ok(
        item.iconPath instanceof vscode.ThemeIcon && item.iconPath.id === "warning",
        `${tag} icon should be 'warning'`,
      );
    }
  });

  test("CommentItemTreeItem: other tags get the check-circle icon", () => {
    const entry: CommentEntry = { tag: "TODO", message: "implement", line: 2 };
    const item = createCommentItemTreeItem(entry, "file:///test.ts", "L3: implement");
    assert.ok(
      item.iconPath instanceof vscode.ThemeIcon && item.iconPath.id === "check-circle",
      "TODO icon should be 'check-circle'",
    );
  });

  test("CommentItemTreeItem: command selection starts at the entry line", () => {
    const entry: CommentEntry = { tag: "TODO", message: "test", line: 3 };
    const item = createCommentItemTreeItem(entry, "file:///test.ts", "L4: test");
    const args = item.command?.arguments;
    assert.ok(Array.isArray(args) && args.length >= 2);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const sel = (args[1] as { selection: vscode.Range }).selection;
    assert.strictEqual(sel.start.line, 3);
  });
});

suite("markers-tree — getChildren()", () => {
  test("no element → Bookmarks and Comments sections", () => {
    const provider = makeProvider();
    const children = provider.getChildren();
    assert.strictEqual(children.length, 2);
    assert.ok(children[0].kind === "section" && children[0].sectionId === "bookmarks");
    assert.ok(children[1].kind === "section" && children[1].sectionId === "comments");
  });

  test("bookmarks section with no bookmarks → placeholder", () => {
    const provider = makeProvider();
    const children = provider.getChildren(createSectionTreeItem("Bookmarks", "bookmarks"));
    assert.strictEqual(children.length, 1);
    assert.ok(children[0].kind === "placeholder");
    assert.strictEqual(children[0].label, "No bookmarks");
  });

  test("comments section with no comments → 'No comments found' placeholder", () => {
    const provider = makeProvider();
    const children = provider.getChildren(createSectionTreeItem("Comments", "comments"));
    assert.strictEqual(children.length, 1);
    assert.ok(children[0].kind === "placeholder");
    assert.strictEqual(children[0].label, "No comments found");
  });

  test("bookmarks section dedupes and sorts files by URI", () => {
    const bms: Bookmark[] = [
      { uri: "file:///b.ts", line: 0 },
      { uri: "file:///a.ts", line: 2 },
      { uri: "file:///b.ts", line: 5 },
    ];
    const provider = makeProvider(bms);
    const children = provider.getChildren(createSectionTreeItem("Bookmarks", "bookmarks"));
    assert.strictEqual(children.length, 2);
    assert.ok(children[0].kind === "markerFile" && children[1].kind === "markerFile");
    assert.ok(children[0].fileUri < children[1].fileUri);
  });

  test("bookmark file → items sorted by line ascending", () => {
    const uri = "file:///test.ts";
    const bms: Bookmark[] = [
      { uri, line: 10 },
      { uri, line: 2 },
      { uri, line: 7 },
    ];
    const provider = makeProvider(bms);
    const children = provider.getChildren(createMarkerFileTreeItem(uri, "test.ts", "bookmarks"));
    assert.strictEqual(children.length, 3);
    assert.ok(children[0].kind === "bookmarkItem");
    assert.strictEqual(children[0].bookmark.line, 2);
    assert.ok(children[2].kind === "bookmarkItem");
    assert.strictEqual(children[2].bookmark.line, 10);
  });

  test("other element types → empty array", () => {
    const provider = makeProvider();
    const bm: Bookmark = { uri: "file:///test.ts", line: 0 };
    assert.deepStrictEqual(provider.getChildren(createPlaceholderTreeItem("x")), []);
    assert.deepStrictEqual(provider.getChildren(createBookmarkItemTreeItem(bm, "L1: x")), []);
  });
});

suite("markers-tree — comment scanning", () => {
  test("refreshComments populates word-tag comment items sorted by line", async () => {
    const provider = makeProvider();

    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;

    // FIXME on line 0, TODO on line 1; symbol tags are decoration-only and not listed
    const doc = await vscode.workspace.openTextDocument({
      content: "// FIXME: broken\n// TODO: fix this\n// ! ignored in tree",
      language: "typescript",
    });
    const uri = doc.uri.toString();

    const refreshed = waitForRefresh(provider);
    provider.refreshComments(uri);
    await refreshed;

    const [, commentsSection] = provider.getChildren();
    const fileItems = provider.getChildren(commentsSection);
    const fileItem = fileItems.find(
      (fi): fi is MarkerFileTreeItem => fi.kind === "markerFile" && fi.fileUri === uri,
    );
    assert.ok(fileItem, "should have a file item for the test document");

    const items = provider.getChildren(fileItem);
    assert.strictEqual(items.length, 2, "only the two word tags should be listed");
    assert.ok(typeof items[0].label === "string" && items[0].label.startsWith("L1:"));
    assert.ok(typeof items[1].label === "string" && items[1].label.startsWith("L2:"));
  });
});

suite("markers-tree — label format", () => {
  test("bookmark item label is '(unavailable)' when lineCache is empty", () => {
    const uri = "file:///test.ts";
    const provider = makeProvider([{ uri, line: 4 }]);
    const children = provider.getChildren(createMarkerFileTreeItem(uri, "test.ts", "bookmarks"));
    assert.strictEqual(children.length, 1);
    assert.ok(children[0].kind === "bookmarkItem");
    assert.strictEqual(children[0].label, "L5: (unavailable)");
  });
});

suite("markers-tree — real bookmark line label", () => {
  test("bookmark label is 'L<n>: <trimmed text>' once the line text is loaded", async () => {
    const doc = await vscode.workspace.openTextDocument({
      content: "line zero\n  bookmark text  \nline two",
      language: "typescript",
    });
    const uri = doc.uri.toString();
    const provider = makeProvider([{ uri, line: 1 }]);

    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;

    const refreshed = waitForRefresh(provider);
    provider.refreshBookmarks(uri);
    await refreshed;

    const [bookmarksSection] = provider.getChildren();
    const fileItems = provider.getChildren(bookmarksSection);
    const fileItem = fileItems.find(
      (fi): fi is MarkerFileTreeItem => fi.kind === "markerFile" && fi.fileUri === uri,
    );
    assert.ok(fileItem, "should have a bookmark file item for the test document");

    const items = provider.getChildren(fileItem);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].label, "L2: bookmark text");
  });

  test("scanning an open document labels its bookmarks from the document, not the disk", async () => {
    const doc = await vscode.workspace.openTextDocument({
      content: "line zero\r\n  // TODO: open  \r\nlast",
      language: "typescript",
    });
    const uri = doc.uri.toString();
    const bms = [1, 2, 3].map((line) => ({ uri, line })); // line 3 is past the end
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bms,
      getBookmarksForUri: () => bms,
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve([doc.uri]),
      readText: () => assert.fail("an open document must not be read from disk"),
    });

    const refreshed = waitForRefresh(provider);
    provider.setVisible(true);
    await refreshed;

    const labels = provider.getChildren().map((section) =>
      provider
        .getChildren(section)
        .flatMap((file) => provider.getChildren(file))
        .map((item) => item.label),
    );
    assert.deepStrictEqual(labels, [
      ["L2: // TODO: open", "L3: last", "L4: (unavailable)"],
      ["L2: open"],
    ]);
  });
});

suite("markers-tree — removeComment", () => {
  test("removeComment drops the file from the comments section", async () => {
    const provider = makeProvider();

    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;

    const doc = await vscode.workspace.openTextDocument({
      content: "// TODO: implement me",
      language: "typescript",
    });
    const uri = doc.uri.toString();

    const refreshed = waitForRefresh(provider);
    provider.refreshComments(uri);
    await refreshed;

    const commentFileUris = () => {
      const [, commentsSection] = provider.getChildren();
      return provider
        .getChildren(commentsSection)
        .filter((fi): fi is MarkerFileTreeItem => fi.kind === "markerFile")
        .map((fi) => fi.fileUri);
    };
    assert.ok(commentFileUris().includes(uri), "file should be listed before removal");

    const removed = waitForRefresh(provider);
    provider.removeComment(uri);
    await removed;
    assert.ok(!commentFileUris().includes(uri), "file should be gone after removeComment");
  });
});

suite("markers-tree — binary file skipping", () => {
  test("refreshComments with binary bytes does not add entry to comments section", async () => {
    const provider = makeProvider();

    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;

    // Write a temporary file with PNG magic bytes so the scan reads binary data.
    const tmpUri = vscode.Uri.file(path.join(os.tmpdir(), "test-binary.bin"));
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A — invalid UTF-8, no valid text comments
    const binaryContent = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    await vscode.workspace.fs.writeFile(tmpUri, binaryContent);
    try {
      const uri = tmpUri.toString();
      const refreshed = waitForRefresh(provider);
      provider.refreshComments(uri);
      await refreshed;

      const [, commentsSection] = provider.getChildren();
      const fileItems = provider.getChildren(commentsSection);
      const found = fileItems.some(
        (fi): fi is MarkerFileTreeItem => fi.kind === "markerFile" && fi.fileUri === uri,
      );
      assert.ok(!found, "binary file should not appear in the comments section");
    } finally {
      await vscode.workspace.fs.delete(tmpUri);
    }
  });
});

suite("markers-tree — reading files", () => {
  const text = "// TODO: 日本語";
  const utf16le = Buffer.from(`\ufeff${text}`, "utf16le");
  const contents: [name: string, bytes: Uint8Array, label: string | undefined][] = [
    ["utf8 #1 日本語.ts", Buffer.from(text), "L1: 日本語"],
    ["utf16le.ts", utf16le, "L1: 日本語"],
    ["utf16be.ts", Buffer.from(utf16le).swap16(), "L1: 日本語"],
    // The TODO after the invalid UTF-8 would be listed if the file were decoded leniently.
    [
      "binary.bin",
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("\n// TODO: hidden")]),
      undefined,
    ],
  ];

  // Scans every file under root plus a missing one, and checks the listed comments.
  async function checkFiles(root: vscode.Uri) {
    const provider = makeProvider();
    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;
    provider.setVisible(false);
    const uris = contents.map(([name]) => vscode.Uri.joinPath(root, name).toString());
    const missing = vscode.Uri.joinPath(root, "missing.ts").toString();
    for (const uri of [...uris, missing]) provider.refreshComments(uri);
    const shown = waitForRefresh(provider);
    provider.setVisible(true);
    await shown;

    const labels = (uri: string) =>
      provider
        .getChildren(createMarkerFileTreeItem(uri, uri, "comments"))
        .map((item) => item.label);
    contents.forEach(([name, , label], i) => {
      assert.deepStrictEqual(labels(uris[i]), label === undefined ? [] : [label], name);
    });
    assert.deepStrictEqual(labels(missing), []);
  }

  test("local files: UTF-8, UTF-16, binary and missing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inline-markers-"));
    try {
      for (const [name, bytes] of contents) await fs.writeFile(path.join(dir, name), bytes);
      await checkFiles(vscode.Uri.file(dir));
    } finally {
      await fs.rm(dir, { recursive: true });
    }
  });

  test("other schemes are read through their file system provider", async () => {
    const scheme = "inline-markers-test";
    const files = new Map(contents.map(([name, bytes]) => [`/${name}`, bytes]));
    const reads: string[] = [];
    const unsupported = () => {
      throw vscode.FileSystemError.NoPermissions();
    };
    const lookup = (uri: vscode.Uri) => {
      const bytes = files.get(uri.path);
      if (!bytes) throw vscode.FileSystemError.FileNotFound(uri);
      return bytes;
    };
    const registration = vscode.workspace.registerFileSystemProvider(scheme, {
      onDidChangeFile: () => new vscode.Disposable(() => {}),
      watch: () => new vscode.Disposable(() => {}),
      stat: (uri) => ({
        type: vscode.FileType.File,
        ctime: 0,
        mtime: 0,
        size: lookup(uri).length,
      }),
      readFile: (uri) => {
        reads.push(uri.path);
        return lookup(uri);
      },
      readDirectory: unsupported,
      createDirectory: unsupported,
      writeFile: unsupported,
      delete: unsupported,
      rename: unsupported,
    });
    try {
      await checkFiles(vscode.Uri.from({ scheme, path: "/" }));
      for (const name of files.keys()) assert.ok(reads.includes(name), name);
    } finally {
      registration.dispose();
    }
  });
});

suite("markers-tree — lazy loading", () => {
  test("refresh* when not visible does not fire onDidChangeTreeData", () => {
    const provider = makeProvider();
    let fired = false;
    provider.onDidChangeTreeData(() => {
      fired = true;
    });
    provider.refreshBookmarks();
    provider.refreshComments("file:///test.ts");
    provider.removeComment("file:///test.ts");
    void provider.refreshAll();
    assert.strictEqual(fired, false);
  });

  // The test host opens no workspace folder, so findFiles finds nothing; whether a full rescan
  // ran is observed through the bookmark line text, which only a scan loads.
  function bookmarkLabels(provider: Provider, uri: string) {
    const [bookmarksSection] = provider.getChildren();
    const fileItem = provider
      .getChildren(bookmarksSection)
      .find((fi): fi is MarkerFileTreeItem => fi.kind === "markerFile" && fi.fileUri === uri);
    assert.ok(fileItem, "should have a bookmark file item for the test document");
    return provider.getChildren(fileItem).map((i) => i.label);
  }

  async function openBookmarkTarget() {
    const doc = await vscode.workspace.openTextDocument({
      content: "first\n  added while hidden  \nthird",
      language: "typescript",
    });
    return doc.uri.toString();
  }

  test("refreshAll while hidden rescans on the next show", async () => {
    const bms: Bookmark[] = [];
    const provider = makeProvider(bms);

    const initial = waitForRefresh(provider);
    provider.setVisible(true);
    await initial;
    provider.setVisible(false);

    const uri = await openBookmarkTarget();
    bms.push({ uri, line: 1 });
    void provider.refreshAll();

    const shown = waitForRefresh(provider);
    provider.setVisible(true);
    await shown;
    assert.deepStrictEqual(bookmarkLabels(provider, uri), ["L2: added while hidden"]);
  });

  test("refreshAll while hidden during a scan rescans on the next show", async () => {
    const bms: Bookmark[] = [];
    const provider = makeProvider(bms);

    provider.setVisible(true); // starts the first scan, which is still running below
    provider.setVisible(false);
    void provider.refreshAll();
    await waitForRefresh(provider); // the first scan finishes

    const uri = await openBookmarkTarget();
    bms.push({ uri, line: 1 });

    const shown = waitForRefresh(provider);
    provider.setVisible(true);
    await shown;
    assert.deepStrictEqual(bookmarkLabels(provider, uri), ["L2: added while hidden"]);
  });
});

suite("markers-tree — incremental refresh", () => {
  async function show(provider: Provider) {
    const done = waitForRefresh(provider);
    provider.setVisible(true);
    await done;
  }

  function files(provider: Provider) {
    return provider
      .getChildren(provider.getChildren()[1])
      .flatMap((item) => (item.kind === "markerFile" ? [item.fileUri] : []));
  }

  test("full and incremental scans reuse text for bookmarks and load excluded files separately", async () => {
    const file = vscode.Uri.parse("file:///source.ts");
    const uri = file.toString();
    const excluded = "file:///notes.md";
    const bookmarks = [
      { uri, line: 0 },
      { uri, line: 2 },
      { uri: excluded, line: 0 },
    ];
    const reads: string[] = [];
    const targets: vscode.Uri[] = [];
    let source = "// TODO: test\r\nother\r\n  last  ";
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bookmarks,
      getBookmarksForUri: (key) => bookmarks.filter((b) => b.uri === key),
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve([file]),
      readText: (target) => {
        const key = target.toString();
        reads.push(key);
        targets.push(target);
        return Promise.resolve(key === uri ? source : "notes");
      },
    });
    const labels = (key: string) =>
      provider
        .getChildren(createMarkerFileTreeItem(key, key, "bookmarks"))
        .map((item) => item.label);

    await show(provider);
    assert.deepStrictEqual(reads, [uri, excluded]);
    // Asserted here, not in readText: a throw during the scan would only surface as a timeout.
    assert.strictEqual(targets[0], file, "a full scan should pass on the Uri from findFiles");
    assert.deepStrictEqual(files(provider), [uri]);
    assert.deepStrictEqual(labels(uri), ["L1: // TODO: test", "L3: last"]);
    assert.deepStrictEqual(labels(excluded), ["L1: notes"]);

    reads.length = 0;
    targets.length = 0;
    source = "";
    await provider.refreshAll();
    assert.deepStrictEqual(reads, [uri, excluded]);
    assert.strictEqual(targets[0], file, "a full scan should pass on the Uri from findFiles");
    assert.deepStrictEqual(files(provider), []);
    assert.deepStrictEqual(labels(uri), ["L1: ", "L3: (unavailable)"]);

    reads.length = 0;
    source = "updated";
    const done = waitForRefresh(provider);
    provider.refreshComments(uri);
    await done;
    assert.deepStrictEqual(reads, [uri]);
    assert.deepStrictEqual(labels(uri), ["L1: updated", "L3: (unavailable)"]);
  });

  test("closing a file outside the workspace keeps its bookmark labels and drops unsaved text", async () => {
    const uri = "file:///outside.ts";
    const bookmarks = [{ uri, line: 0 }];
    let source = "unsaved";
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bookmarks,
      getBookmarksForUri: (key) => bookmarks.filter((b) => b.uri === key),
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve([]),
      readText: () => Promise.resolve(source),
    });
    await show(provider);

    source = "saved";
    const done = waitForRefresh(provider);
    provider.documentClosed(uri, false);
    await done;
    assert.deepStrictEqual(
      provider
        .getChildren(createMarkerFileTreeItem(uri, uri, "bookmarks"))
        .map((item) => item.label),
      ["L1: saved"],
    );
  });

  test("files.exclude with a when clause only excludes files that have the sibling", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inline-markers-when-"));
    const config = vscode.workspace.getConfiguration("files", null);
    const previous = config.inspect("exclude")?.globalValue;
    try {
      const uris = ["built.js", "built.ts", "own.js"].map((name) =>
        vscode.Uri.file(path.join(dir, name)),
      );
      for (const uri of uris) await fs.writeFile(uri.fsPath, "// TODO: test");
      await config.update(
        "exclude",
        { "**/*.js": { when: "$(basename).ts" } },
        vscode.ConfigurationTarget.Global,
      );
      let exclude: unknown;
      const provider = createMarkersTreeProvider({
        getBookmarks: () => [],
        getBookmarksForUri: () => [],
        getScanConfig: readCommentScanConfig,
        findFiles: (_include, glob) => {
          exclude = glob;
          return Promise.resolve(uris);
        },
      });
      const expected = [uris[1], uris[2]].map(String);
      await show(provider);
      assert.ok(typeof exclude === "string" && !exclude.includes("*.js"));
      assert.deepStrictEqual(files(provider), expected);

      const done = waitForRefresh(provider);
      provider.refreshComments(uris[0].toString());
      await done;
      assert.deepStrictEqual(files(provider), expected);

      // the sibling goes and comes back, without any event for the file it excludes
      const [js, ts, own] = uris;
      const removed = waitForRefresh(provider);
      await fs.rm(ts.fsPath);
      provider.removeComment(ts.toString());
      await removed;
      assert.deepStrictEqual(files(provider), [js, own].map(String));

      const created = waitForRefresh(provider);
      await fs.writeFile(ts.fsPath, "// TODO: test");
      provider.refreshCreated(ts.toString());
      await created;
      assert.deepStrictEqual(files(provider), expected);

      // renaming the sibling away reveals the file, and excludes the one it now matches
      const renamed = vscode.Uri.file(path.join(dir, "own.ts"));
      const moved = waitForRefresh(provider);
      await fs.rename(ts.fsPath, renamed.fsPath);
      provider.removeComment(ts.toString());
      provider.refreshCreated(renamed.toString());
      await moved;
      assert.deepStrictEqual(files(provider), [js, renamed].map(String));
    } finally {
      await config.update("exclude", previous, vscode.ConfigurationTarget.Global);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("bookmark labels survive while a full refresh is running and when it fails", async () => {
    const uri = "file:///source.ts";
    const bookmarks = [{ uri, line: 0 }];
    let source = "before";
    let findFiles = () => Promise.resolve<vscode.Uri[]>([]);
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bookmarks,
      getBookmarksForUri: (key) => bookmarks.filter((b) => b.uri === key),
      getScanConfig: readCommentScanConfig,
      findFiles: () => findFiles(),
      readText: () => Promise.resolve(source),
    });
    const labels = () =>
      provider
        .getChildren(createMarkerFileTreeItem(uri, uri, "bookmarks"))
        .map((item) => item.label);

    await show(provider);
    assert.deepStrictEqual(labels(), ["L1: before"]);

    source = "after";
    findFiles = () => Promise.reject(new Error("findFiles failed"));
    await assert.rejects(provider.refreshAll(), /findFiles failed/);
    assert.deepStrictEqual(labels(), ["L1: before"]);

    let finish: (uris: vscode.Uri[]) => void = () => {};
    findFiles = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const refreshed = provider.refreshAll();
    assert.deepStrictEqual(labels(), ["L1: before"]);
    finish([]);
    await refreshed;
    assert.deepStrictEqual(labels(), ["L1: after"]);
  });

  for (const [name, notify] of [
    ["change", (p: Provider) => p.refreshComments("file:///a.ts")],
    ["creation", (p: Provider) => p.refreshCreated("file:///a.ts")],
    ["deletion", (p: Provider) => p.removeComment("file:///a.ts")],
    ["bookmark change", (p: Provider) => p.refreshBookmarks()],
  ] as const) {
    test(`a ${name} after a failed scan rescans everything`, async () => {
      let findFiles = () => Promise.resolve<vscode.Uri[]>([]);
      const provider = createMarkersTreeProvider({
        getBookmarks: () => [],
        getBookmarksForUri: () => [],
        getScanConfig: readCommentScanConfig,
        findFiles: () => findFiles(),
        readText: () => Promise.resolve("// TODO: a"),
      });
      await show(provider);
      findFiles = () => Promise.reject(new Error("findFiles failed"));
      await assert.rejects(provider.refreshAll(), /findFiles failed/);

      findFiles = () => Promise.resolve([vscode.Uri.parse("file:///b.ts")]);
      const done = waitForRefresh(provider);
      notify(provider);
      await done;
      assert.deepStrictEqual(files(provider), ["file:///b.ts"]);
    });
  }

  test("scans that keep failing leave no unhandled rejection, and a later event recovers", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      if (reason instanceof Error && reason.message === "findFiles failed") unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let failing = true;
      let scans = 0;
      const provider = createMarkersTreeProvider({
        getBookmarks: () => [],
        getBookmarksForUri: () => [],
        getScanConfig: readCommentScanConfig,
        findFiles: () => {
          scans++;
          return failing
            ? Promise.reject(new Error("findFiles failed"))
            : Promise.resolve([vscode.Uri.parse("file:///b.ts")]);
        },
        readText: () => Promise.resolve("// TODO: a"),
      });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
      provider.setVisible(true);
      await settle();
      for (let i = 0; i < 2; i++) {
        provider.refreshComments("file:///a.ts");
        await settle();
      }
      assert.strictEqual(scans, 3);
      assert.deepStrictEqual(unhandled, []);

      failing = false;
      const done = waitForRefresh(provider);
      provider.refreshComments("file:///a.ts");
      await done;
      assert.deepStrictEqual(files(provider), ["file:///b.ts"]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("hidden bookmark and repeated save events read only affected files", async () => {
    const reads: string[] = [];
    const provider = createMarkersTreeProvider({
      getBookmarks: () => [],
      getBookmarksForUri: () => [],
      getScanConfig: readCommentScanConfig,
      readText: (uri) => {
        reads.push(uri.toString());
        return Promise.resolve(uri.path.endsWith("empty.ts") ? "" : "// TODO: test");
      },
    });
    await show(provider);
    provider.setVisible(false);
    provider.refreshComments("file:///a.ts");
    provider.refreshComments("file:///empty.ts");
    provider.refreshComments("file:///a.ts");
    assert.deepStrictEqual(reads, []);
    await show(provider);
    assert.deepStrictEqual(reads, ["file:///a.ts", "file:///empty.ts"]);
    assert.deepStrictEqual(files(provider), ["file:///a.ts"]);
    reads.length = 0;
    provider.setVisible(false);
    provider.refreshBookmarks();
    await show(provider);
    assert.deepStrictEqual(reads, []);
    assert.deepStrictEqual(files(provider), ["file:///a.ts"]);
    await provider.refreshAll();
    assert.deepStrictEqual(files(provider), []);
  });

  test("a newer save during a read wins, including a change to zero matches", async () => {
    let reads = 0;
    const provider = createMarkersTreeProvider({
      getBookmarks: () => [],
      getBookmarksForUri: () => [],
      getScanConfig: readCommentScanConfig,
      readText: () => Promise.resolve(++reads === 1 ? "// TODO: stale" : "no tags"),
    });
    await show(provider);
    const done = waitForRefresh(provider);
    provider.refreshComments("file:///a.ts");
    provider.refreshComments("file:///a.ts");
    await done;
    assert.strictEqual(reads, 2);
    assert.deepStrictEqual(files(provider), []);
  });

  test("deleting files and folders together drops exactly their entries", async () => {
    const uris = ["a.ts", "b.ts", "dir/c.ts", "dir/sub/d.ts", "dir2/e.ts"].map(
      (name) => `file:///src/${name}`,
    );
    const bms = uris.map((uri) => ({ uri, line: 0 }));
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bms,
      getBookmarksForUri: (uri) => bms.filter((b) => b.uri === uri),
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve(uris.map((uri) => vscode.Uri.parse(uri))),
      readText: () => Promise.resolve("// TODO: x"),
    });
    await show(provider);
    assert.deepStrictEqual(files(provider), uris);
    provider.setVisible(false);
    provider.removeComment("file:///src/a.ts");
    provider.removeComment("file:///src/dir");
    await show(provider);
    assert.deepStrictEqual(files(provider), [uris[1], uris[4]]);
    assert.deepStrictEqual(
      uris.map(
        (uri) => provider.getChildren(createMarkerFileTreeItem(uri, uri, "bookmarks"))[0].label,
      ),
      [
        "L1: (unavailable)",
        "L1: // TODO: x",
        "L1: (unavailable)",
        "L1: (unavailable)",
        "L1: // TODO: x",
      ],
    );
  });

  test("deleting a scanned file without tags drops its bookmark text", async () => {
    const uri = "file:///src/plain.ts";
    const provider = createMarkersTreeProvider({
      getBookmarks: () => [{ uri, line: 0 }],
      getBookmarksForUri: () => [{ uri, line: 0 }],
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve([vscode.Uri.parse(uri)]),
      readText: () => Promise.resolve("no tags"),
    });
    const label = () =>
      provider.getChildren(createMarkerFileTreeItem(uri, uri, "bookmarks"))[0].label;
    await show(provider);
    assert.deepStrictEqual(files(provider), []);
    assert.strictEqual(label(), "L1: no tags");
    const done = waitForRefresh(provider);
    provider.removeComment(uri);
    await done;
    assert.strictEqual(label(), "L1: (unavailable)");
  });

  test("bookmark labels of a closed file: line endings, last line and lines out of range", async () => {
    const uri = "file:///a.ts";
    const bms = [4, 0, 2, 1, 3, 1].map((line) => ({ uri, line }));
    const provider = createMarkersTreeProvider({
      getBookmarks: () => bms,
      getBookmarksForUri: () => bms,
      getScanConfig: readCommentScanConfig,
      findFiles: () => Promise.resolve([]),
      readText: () => Promise.resolve("  first \r\n\n third\nlast"),
    });
    await show(provider);
    assert.deepStrictEqual(
      provider
        .getChildren(createMarkerFileTreeItem(uri, uri, "bookmarks"))
        .map((item) => item.label),
      ["L1: first", "L2: ", "L2: ", "L3: third", "L4: last", "L5: (unavailable)"],
    );
  });

  test("the cached comments and bookmark lines do not keep the file texts alive", async function () {
    this.timeout(20_000);
    const uris = Array.from({ length: 20 }, (_, i) => `file:///src/file-${i}.ts`);
    const filler = "const value = 1;\n".repeat(60_000); // about 1 MB
    const bytesWith = (line: string, bms: Bookmark[]) =>
      retainedBytes(async () => {
        const provider = createMarkersTreeProvider({
          getBookmarks: () => bms,
          getBookmarksForUri: (uri) => bms.filter((b) => b.uri === uri),
          getScanConfig: readCommentScanConfig,
          findFiles: () => Promise.resolve(uris.map((uri) => vscode.Uri.parse(uri))),
          readText: (uri) => Promise.resolve(`${line} ${uri.path}\n${filler}`),
        });
        await show(provider);
        return provider;
      });
    const comments = await bytesWith("// TODO: a message long enough", []);
    assert.ok(comments < 5_000_000, `${comments} bytes retained by the comments`);
    const lines = await bytesWith(
      "const bookmarked = true;",
      uris.map((uri) => ({ uri, line: 0 })),
    );
    assert.ok(lines < 5_000_000, `${lines} bytes retained by the bookmark lines`);
  });

  test("folder deletion during a read drops descendants and preserves siblings", async () => {
    const provider = createMarkersTreeProvider({
      getBookmarks: () => [],
      getBookmarksForUri: () => [],
      getScanConfig: readCommentScanConfig,
      readText: () => Promise.resolve("// TODO: test"),
    });
    await show(provider);
    const done = waitForRefresh(provider);
    provider.refreshComments("file:///src/first.ts");
    provider.refreshComments("file:///src/nested/second.ts");
    provider.refreshComments("file:///src2/third.ts");
    provider.removeComment("file:///src");
    await done;
    assert.deepStrictEqual(files(provider), ["file:///src2/third.ts"]);
    provider.setVisible(false);
    provider.removeComment("file:///src2");
    await show(provider);
    assert.deepStrictEqual(files(provider), []);
  });
});

suite("markers-tree — API surface", () => {
  test("createMarkersTreeProvider returns the expected API", () => {
    const provider = makeProvider();
    assert.strictEqual(typeof provider.getChildren, "function");
    assert.strictEqual(typeof provider.getTreeItem, "function");
    assert.strictEqual(typeof provider.setVisible, "function");
    assert.strictEqual(typeof provider.refreshBookmarks, "function");
    assert.strictEqual(typeof provider.refreshComments, "function");
    assert.strictEqual(typeof provider.removeComment, "function");
    assert.strictEqual(typeof provider.refreshAll, "function");
    assert.ok(provider.onDidChangeTreeData !== undefined);
  });
});

suite("markers-tree — large files", () => {
  test("a closed file above 5 MB is not scanned, but its bookmark text is shown", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inline-markers-large-"));
    try {
      const write = async (name: string, size: number) => {
        const file = path.join(dir, name);
        await fs.writeFile(file, "// TODO: big\n".padEnd(size, " "));
        return vscode.Uri.file(file).toString();
      };
      const limit = 5 * 1024 * 1024;
      const atLimit = await write("at-limit.ts", limit);
      const large = await write("large.ts", limit + 1);
      const provider = createMarkersTreeProvider({
        getBookmarks: () => [{ uri: large, line: 0 }],
        getBookmarksForUri: (uri) => (uri === large ? [{ uri, line: 0 }] : []),
        getScanConfig: readCommentScanConfig,
        findFiles: () => Promise.resolve([atLimit, large].map((uri) => vscode.Uri.parse(uri))),
      });
      const done = waitForRefresh(provider);
      provider.setVisible(true);
      await done;
      assert.deepStrictEqual(
        provider
          .getChildren(createSectionTreeItem("Comments", "comments"))
          .flatMap((n) => (n.kind === "markerFile" ? [n.fileUri] : [])),
        [atLimit],
      );
      assert.deepStrictEqual(
        provider
          .getChildren(createMarkerFileTreeItem(large, "large.ts", "bookmarks"))
          .map((n) => n.label),
        ["L1: // TODO: big"],
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("opening and closing a file above 5 MB lists and unlists its comments", async function () {
    this.timeout(20_000);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inline-markers-large-"));
    const registrations: vscode.Disposable[] = [];
    try {
      const file = vscode.Uri.file(path.join(dir, "large.txt"));
      // multi-byte text: above the limit in bytes, below it in characters
      const line = `${"あ".repeat(100)}\n`;
      await fs.writeFile(file.fsPath, `// TODO: big\n${line.repeat(18_000)}`);
      const provider = createMarkersTreeProvider({
        getBookmarks: () => [],
        getBookmarksForUri: () => [],
        getScanConfig: readCommentScanConfig,
        findFiles: () => Promise.resolve([file]),
      });
      const listed = () =>
        provider
          .getChildren(createSectionTreeItem("Comments", "comments"))
          .flatMap((n) => (n.kind === "markerFile" ? [n.fileUri] : []));
      registrations.push(
        vscode.workspace.onDidOpenTextDocument((d) => provider.documentOpened(d.uri.toString())),
        vscode.workspace.onDidCloseTextDocument((d) =>
          provider.documentClosed(d.uri.toString(), true),
        ),
      );

      const shown = waitForRefresh(provider);
      provider.setVisible(true);
      await shown;
      assert.deepStrictEqual(listed(), []);

      const opened = waitForRefresh(provider);
      // not openTextDocument, which would keep the document open after its editor is closed
      await vscode.commands.executeCommand("vscode.open", file);
      await opened;
      assert.deepStrictEqual(listed(), [file.toString()]);

      // changing the language closes and reopens the document: it must stay listed
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString());
      assert.ok(doc);
      const reopened = waitForRefresh(provider);
      await vscode.languages.setTextDocumentLanguage(doc, "markdown");
      await reopened;
      assert.deepStrictEqual(listed(), [file.toString()]);

      const closed = waitForRefresh(provider);
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      await closed;
      assert.deepStrictEqual(listed(), []);
    } finally {
      for (const r of registrations) r.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
