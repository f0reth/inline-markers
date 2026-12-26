import {
  DecorationOptions,
  MarkdownString,
  Range,
  TextEditor,
  TextEditorDecorationType,
} from "vscode";

// The subset of DecorationOptions this extension uses. sameDecoration compares every field here,
// so a new field must be added to both.
export interface Decoration {
  range: Range;
  hoverMessage?: string; // plain text, shown as written
  renderOptions?: { after: { contentText: string } };
}

interface SentDecorations {
  version: number;
  decorations: readonly Decoration[];
}

function sameDecoration(a: Decoration, b: Decoration): boolean {
  return (
    a.hoverMessage === b.hoverMessage &&
    a.renderOptions?.after.contentText === b.renderOptions?.after.contentText &&
    a.range.isEqual(b.range)
  );
}

function sameDecorations(a: readonly Decoration[], b: readonly Decoration[]): boolean {
  return a.length === b.length && a.every((d, i) => sameDecoration(d, b[i]));
}

// VS Code reads a string hoverMessage as Markdown, so the text is escaped
function toOptions({ hoverMessage, ...rest }: Decoration): DecorationOptions {
  if (hoverMessage === undefined) return rest;
  return { ...rest, hoverMessage: new MarkdownString().appendText(hoverMessage) };
}

// editor.setDecorations that skips resending non-empty decorations the editor already shows.
// State is held per editor and decoration type, so split editors and recreated types start fresh.
export function createDecorationSetter() {
  const sent = new WeakMap<TextEditor, WeakMap<TextEditorDecorationType, SentDecorations>>();

  // decorations is kept for the next comparison: the caller must not mutate it afterwards
  return (editor: TextEditor, type: TextEditorDecorationType, decorations: Decoration[]): void => {
    let byType = sent.get(editor);
    if (!byType) {
      byType = new WeakMap();
      sent.set(editor, byType);
    }

    // VS Code moves the shown ranges along with edits, so what was sent for another document
    // version says nothing about what is shown now
    const { version } = editor.document;
    const last = byType.get(type);
    if (
      decorations.length > 0 &&
      last?.version === version &&
      sameDecorations(last.decorations, decorations)
    ) {
      return;
    }

    editor.setDecorations(type, decorations.map(toOptions));
    byType.set(type, { version, decorations });
  };
}
