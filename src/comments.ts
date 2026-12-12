import {
  DecorationOptions,
  Range,
  TextDocument,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  window,
  workspace,
} from "vscode";

import { CommentScanConfig, readCommentScanConfig } from "./comment-config";
import { isExcluded, ScanMatch, scanText } from "./comment-scanner";

export type { ScanMatch } from "./comment-scanner";

function toRange(p: ScanMatch["range"]): Range {
  return new Range(p.startLine, p.startCharacter, p.endLine, p.endCharacter);
}

// Decoration manager for comment tags. Owns one TextEditorDecorationType per configured tag
// and delegates all parsing to the shared, vscode-independent comment-scanner.
export function createBetterComments() {
  let tagDecorators: TextEditorDecorationType[] = [];
  const clearBackgroundDeco = window.createTextEditorDecorationType({
    backgroundColor: "transparent",
  });
  const cache = new Map<string, ScanMatch[]>();

  // assigned by updateSettingsAndRecreate(), which runs before this factory returns
  let scanConfig!: CommentScanConfig;

  // reusable option buffers (one array per tag) — reset per show to limit GC pressure
  let perTagOpts: DecorationOptions[][] = [];
  const clearOpts: DecorationOptions[] = [];

  function analyzeDocument(doc: TextDocument): void {
    // match workspace-relative paths, as workspace.findFiles does for the same globs
    if (isExcluded(workspace.asRelativePath(doc.uri, false), scanConfig.excludeRes)) {
      cache.delete(doc.uri.toString());
      return;
    }
    cache.set(
      doc.uri.toString(),
      scanText(doc.getText(), scanConfig.matcher, scanConfig.multiline),
    );
  }

  // renders the cached matches of editor's document into editor; whether it is the active
  // editor is the caller's concern
  function showForEditor(editor: TextEditor): void {
    for (const arr of perTagOpts) arr.length = 0;
    clearOpts.length = 0;

    const matches = cache.get(editor.document.uri.toString()) ?? [];
    for (const m of matches) {
      perTagOpts[m.tagIndex]?.push({ range: toRange(m.range), hoverMessage: m.message });
      clearOpts.push({ range: toRange(m.tagRange) });
    }

    for (let i = 0; i < tagDecorators.length; i++) {
      editor.setDecorations(tagDecorators[i], perTagOpts[i] ?? []);
    }
    editor.setDecorations(clearBackgroundDeco, clearOpts);
  }

  function removeForDocument(uri: Uri): void {
    cache.delete(uri.toString());
  }

  function disposeDecorators(): void {
    for (const d of tagDecorators) d.dispose();
    tagDecorators = [];
  }

  function updateSettingsAndRecreate(): void {
    scanConfig = readCommentScanConfig();
    const { tags } = scanConfig.matcher;

    disposeDecorators();
    tagDecorators = tags.map((t) => {
      const decoLines: string[] = [];
      if (t.strikethrough) decoLines.push("line-through");
      if (t.underline) decoLines.push("underline");
      return window.createTextEditorDecorationType({
        color: t.color,
        fontWeight: t.bold ? "bold" : undefined,
        fontStyle: t.italic ? "italic" : undefined,
        textDecoration: decoLines.length > 0 ? decoLines.join(" ") : undefined,
      });
    });

    perTagOpts = tags.map(() => []);

    for (const doc of workspace.textDocuments) {
      analyzeDocument(doc);
    }
  }

  function getTagMatches(uri: Uri): ScanMatch[] {
    return cache.get(uri.toString()) ?? [];
  }

  // the config compiled at the last updateSettingsAndRecreate(), shared with the markers tree
  function getScanConfig(): CommentScanConfig {
    return scanConfig;
  }

  function dispose(): void {
    disposeDecorators();
    clearBackgroundDeco.dispose();
    cache.clear();
  }

  updateSettingsAndRecreate();

  return {
    analyzeDocument,
    showForEditor,
    removeForDocument,
    updateSettingsAndRecreate,
    getTagMatches,
    getScanConfig,
    dispose,
  };
}
