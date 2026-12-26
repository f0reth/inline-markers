import { Range, TextDocument } from "vscode";

import { CommentScanConfig } from "./comment-config";
import { ScanMatch, scanText } from "./comment-scanner";

interface CachedScan {
  version: number;
  config: CommentScanConfig;
  matches: readonly ScanMatch[];
}

// Last scan of each open document. Weak keys: a closed document releases its entry, and a
// reopened one is a new instance that never sees it.
const scans = new WeakMap<TextDocument, CachedScan>();

// The whole text of doc. Without a range, VS Code would keep a copy of it until the next edit.
function readText(doc: TextDocument): string {
  return doc.getText(new Range(0, 0, doc.lineCount, 0));
}

// scanText for an open document (unsaved edits included), shared by the tag decorations and the
// markers tree. The result is reused until the document changes or the config is recompiled
// (each compilation is a new object), so callers must not mutate it.
export function scanDocument(doc: TextDocument, config: CommentScanConfig): readonly ScanMatch[] {
  const { version } = doc;
  const cached = scans.get(doc);
  if (cached?.version === version && cached.config === config) return cached.matches;
  const matches = scanText(readText(doc), config.matcher, config.multiline);
  scans.set(doc, { version, config, matches });
  return matches;
}
