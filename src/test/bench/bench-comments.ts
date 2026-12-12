import * as assert from "node:assert";

import * as vscode from "vscode";

import { createBetterComments } from "../../comments";
import { BenchResult, measure, printResults } from "./stats";
import { loadFixtureDocuments, openRealisticEditor } from "./utils";

export async function runCommentsBench() {
  const better = createBetterComments();
  const results: BenchResult[] = [];

  for (const lineCount of [100, 1000, 10000]) {
    // showForDocument はアクティブエディタにしか描画しないので、計測前にアクティブにしておく
    const editor = await openRealisticEditor(lineCount);
    const { document: doc } = editor;

    results.push(
      await measure(`comments analyzeDocument (${lineCount} lines)`, () => {
        better.analyzeDocument(doc);
      }),
    );
    const matches = better.getTagMatches(doc.uri).length;
    assert.ok(matches > 0, "realistic source should contain tag comments");

    results.push(
      await measure(`comments showForDocument (${lineCount} lines, ${matches} tags)`, () => {
        better.showForDocument(doc.uri);
      }),
    );
  }

  // 実際の起動・設定変更時は開いている全文書をまとめて解析する
  const fixtureDocs = await loadFixtureDocuments();
  const totalLines = fixtureDocs.reduce((s, d) => s + d.lineCount, 0);
  results.push(
    await measure(`comments analyzeDocument (10 files, ${totalLines} lines)`, () => {
      for (const doc of fixtureDocs) better.analyzeDocument(doc);
    }),
  );

  // 設定変更時: matcher / decoration type を作り直し、開いている全文書を再解析する
  const openDocs = vscode.workspace.textDocuments;
  const openLines = openDocs.reduce((s, d) => s + d.lineCount, 0);
  results.push(
    await measure(
      `comments updateSettingsAndRecreate (${openDocs.length} open docs, ${openLines} lines)`,
      () => {
        better.updateSettingsAndRecreate();
      },
      { iterations: 30, warmup: 3 },
    ),
  );

  better.dispose();
  printResults(results, "comments");
}
