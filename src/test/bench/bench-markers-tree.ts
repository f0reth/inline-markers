import * as assert from "node:assert";

import * as vscode from "vscode";

import { readCommentScanConfig } from "../../comment-config";
import { MarkersTreeNode, createMarkersTreeProvider } from "../../markers-tree";
import { Bookmark } from "../../types";
import { BenchResult, measure, printResults } from "./stats";

// サイドバーの TODO/FIXME 一覧。esbuild.js --bench が生成するワークスペース
// （dist/test/bench/workspace: src/ 配下の .ts 群 + 除外対象の .md / node_modules）を
// findFiles → readFile → scanText で全走査する。
export async function runMarkersTreeBench() {
  assert.ok(vscode.workspace.workspaceFolders?.length, "bench workspace is not opened");

  const bookmarks = new Map<string, Bookmark[]>();
  const provider = createMarkersTreeProvider({
    getBookmarks: () => [...bookmarks.values()].flat(),
    getBookmarksForUri: (uri) => bookmarks.get(uri) ?? [],
    getScanConfig: readCommentScanConfig,
  });

  // 表示状態にすると初回の全走査が始まり、完了時に onDidChangeTreeData が発火する
  const show = () =>
    new Promise<void>((resolve) => {
      const sub = provider.onDidChangeTreeData(() => {
        sub.dispose();
        resolve();
      });
      provider.setVisible(true);
    });
  await show();

  const commentsSection = provider
    .getChildren()
    .find((n) => n.kind === "section" && n.sectionId === "comments");
  assert.ok(commentsSection);
  const listed = provider
    .getChildren(commentsSection)
    .flatMap((n) => (n.kind === "markerFile" ? [n.fileUri] : []));
  assert.ok(listed.length > 0, "workspace should contain TODO/FIXME comments");
  // 除外（comments.exclude の *.md、search.exclude の node_modules）が効いていること
  assert.ok(
    listed.every((u) => !u.endsWith(".md") && !u.includes("node_modules")),
    "excluded files were scanned",
  );

  const allFiles = await vscode.workspace.findFiles("**/*");
  const sourceFiles = await vscode.workspace.findFiles("src/**/*.ts");

  const results: BenchResult[] = [];
  results.push(
    await measure(
      `markers-tree refreshAll (${sourceFiles.length} source files of ${allFiles.length}, ${listed.length} with tags)`,
      () => provider.refreshAll(),
      { iterations: 10, warmup: 2 },
    ),
  );

  results.push(
    await measure("markers-tree show after bookmark refresh", () => {
      provider.setVisible(false);
      provider.refreshBookmarks();
      return show();
    }),
  );
  results.push(
    await measure("markers-tree show after repeated saves of one file", () => {
      provider.setVisible(false);
      for (let i = 0; i < 10; i++) provider.refreshComments(listed[0]);
      return show();
    }),
  );

  // Simulate the two halves of a folder move against the generated workspace.
  const src = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "src").toString();
  provider.setVisible(false);
  provider.removeComment(src);
  await show();
  assert.equal(provider.getChildren(commentsSection)[0].kind, "placeholder");
  provider.setVisible(false);
  provider.refreshCreated(src);
  await show();
  assert.deepStrictEqual(
    provider
      .getChildren(commentsSection)
      .flatMap((n) => (n.kind === "markerFile" ? [n.fileUri] : [])),
    listed,
  );

  // TreeView が展開時に辿るのと同じ getChildren の全走査
  const walk = (node?: MarkersTreeNode): number =>
    provider.getChildren(node).reduce((n, child) => n + 1 + walk(child), 0);
  const nodeCount = walk();
  results.push(
    await measure(`markers-tree getChildren full tree (${nodeCount} nodes)`, () => {
      walk();
    }),
  );

  for (const file of sourceFiles.slice(0, 100)) {
    const uri = file.toString();
    bookmarks.set(uri, [{ uri, line: 0 }]);
  }
  results.push(
    await measure(
      `markers-tree refreshAll (${bookmarks.size} bookmarked files)`,
      () => provider.refreshAll(),
      { iterations: 10, warmup: 2 },
    ),
  );

  printResults(results, "markers-tree");
}
