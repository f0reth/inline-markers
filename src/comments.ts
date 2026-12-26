import {
  Range,
  TextDocument,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  window,
  workspace,
} from "vscode";

import { CommentScanConfig, readCommentScanConfig } from "./comment-config";
import { isPathExcluded, ScanMatch } from "./comment-scanner";
import { Decoration, createDecorationSetter } from "./decoration-setter";
import { scanDocument } from "./document-scan";

export type { ScanMatch } from "./comment-scanner";

function toRange(p: ScanMatch["range"]): Range {
  return new Range(p.startLine, p.startCharacter, p.endLine, p.endCharacter);
}

// Decoration manager for comment tags. Owns one TextEditorDecorationType per configured tag
// and delegates all parsing to scanDocument, whose results the markers tree shares.
export function createBetterComments() {
  let tagDecorators: TextEditorDecorationType[] = [];
  const clearBackgroundDeco = window.createTextEditorDecorationType({
    backgroundColor: "transparent",
  });
  const cache = new Map<string, readonly ScanMatch[]>();
  const setDecorations = createDecorationSetter();

  // assigned by updateSettingsAndRecreate(), which runs before this factory returns
  let scanConfig!: CommentScanConfig;

  function analyzeDocument(doc: TextDocument): void {
    // match workspace-relative paths, as workspace.findFiles does for the same globs
    if (isPathExcluded(workspace.asRelativePath(doc.uri, false), scanConfig.excludeRes)) {
      cache.delete(doc.uri.toString());
      return;
    }
    cache.set(doc.uri.toString(), scanDocument(doc, scanConfig));
  }

  // renders the cached matches of editor's document into editor; whether it is the active
  // editor is the caller's concern
  function showForEditor(editor: TextEditor): void {
    // setDecorations keeps these arrays, so they cannot be reused between calls
    const perTagOpts: Decoration[][] = tagDecorators.map(() => []);
    const clearOpts: Decoration[] = [];

    const matches = cache.get(editor.document.uri.toString()) ?? [];
    for (const m of matches) {
      perTagOpts[m.tagIndex]?.push({ range: toRange(m.range), hoverMessage: m.message });
      clearOpts.push({ range: toRange(m.tagRange) });
    }

    for (let i = 0; i < tagDecorators.length; i++) {
      setDecorations(editor, tagDecorators[i], perTagOpts[i]);
    }
    setDecorations(editor, clearBackgroundDeco, clearOpts);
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

    for (const doc of workspace.textDocuments) {
      analyzeDocument(doc);
    }
  }

  function getTagMatches(uri: Uri): readonly ScanMatch[] {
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
