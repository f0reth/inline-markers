import { TextDocumentChangeEvent, TextEditor } from "vscode";

import { createBookmarkManager } from "./bookmark";
import { createDiagnosticLine } from "./diagnostic-line";

export interface TextChangeDeps {
  diagLine: Pick<ReturnType<typeof createDiagnosticLine>, "showLineDecoratorForDocument">;
  bookmarkManager: Pick<ReturnType<typeof createBookmarkManager>, "shiftBookmarks">;
  scheduleUpdate: () => void;
  getActiveEditor: () => TextEditor | undefined;
}

// onDidChangeTextDocument handler. It runs on every keystroke, so it only does cheap work and
// leaves the full update to the debounced pipeline (scheduleUpdate).
export function createTextChangeHandler(deps: TextChangeDeps) {
  return (e: TextDocumentChangeEvent): Promise<void> => {
    if (e.document === deps.getActiveEditor()?.document) {
      // edits that keep every line in place: re-show the inline messages right away so they
      // follow the line end instead of waiting for the debounced update
      if (
        e.contentChanges.length > 0 &&
        e.contentChanges.every((c) => c.range.isSingleLine && !c.text.includes("\n"))
      ) {
        deps.diagLine.showLineDecoratorForDocument(e.document.uri);
      }
      deps.scheduleUpdate();
    }
    return deps.bookmarkManager.shiftBookmarks(e.document.uri.toString(), e);
  };
}
