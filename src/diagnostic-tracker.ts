import {
  Diagnostic,
  Position,
  Range,
  TextDocument,
  TextDocumentChangeEvent,
  languages,
} from "vscode";

type Change = Pick<TextDocumentChangeEvent["contentChanges"][number], "range" | "text">;

// Returns a function telling where a range is after the changes of one edit event, whose ranges all
// refer to the text before it. The changes are analyzed once, however many ranges are moved.
// The function returns undefined when a multi-line change replaces the whole range: nothing tells
// then on which of the new lines it belongs.
export function createRangeShifter(changes: readonly Change[]) {
  // bottom-up, so that no change invalidates the positions of the ones still to be applied
  const prepared = changes
    .toSorted((a, b) => b.range.start.compareTo(a.range.start))
    .map(({ range: { start: from, end: to, isSingleLine }, text }) => {
      const lines = text.split("\n");
      const last = lines[lines.length - 1].length;
      const newEnd = new Position(
        from.line + lines.length - 1,
        lines.length > 1 ? last : from.character + last,
      );
      // a position at or after the replaced text
      const move = (p: Position) =>
        new Position(
          p.line + newEnd.line - to.line,
          p.line === to.line ? p.character + newEnd.character - to.character : p.character,
        );
      return { from, to, isSingleLine, newEnd, move };
    });

  return (range: Range): Range | undefined => {
    let { start, end } = range;
    for (const { from, to, isSingleLine, newEnd, move } of prepared) {
      if (start.isAfterOrEqual(from) && start.isBefore(to) && end.isBeforeOrEqual(to)) {
        if (!isSingleLine) return undefined;
        start = from;
        end = newEnd;
        continue;
      }
      if (start.isAfterOrEqual(to)) start = move(start);
      else if (start.isAfterOrEqual(from)) start = newEnd;
      if (end.isAfter(from)) end = end.isBefore(to) ? from : move(end);
      // text inserted at an empty range moves its start only
      if (end.isBefore(start)) end = start;
    }
    return start.isEqual(range.start) && end.isEqual(range.end) ? range : new Range(start, end);
  };
}

interface Tracked {
  reported: Range; // the range the diagnostic had when current was last taken from it
  current: Range;
}

export interface TrackedDiagnostic {
  diagnostic: Diagnostic;
  range: Range; // where the diagnostic is in the current text
}

// languages.getDiagnostics() keeps returning the ranges of the text that was analyzed until the
// source reports again, which can take seconds. This moves them along with the edits meanwhile.
// A diagnostic reported again is a new object (or has a new range), so it starts from its own range.
export function createDiagnosticTracker() {
  const documents = new WeakMap<TextDocument, Map<Diagnostic, Tracked>>();

  // The current diagnostics of doc. Edits are followed from the first call that sees a diagnostic.
  function read(doc: TextDocument): TrackedDiagnostic[] {
    const known = documents.get(doc);
    const next = new Map<Diagnostic, Tracked>();
    const result = languages.getDiagnostics(doc.uri).map((diagnostic) => {
      let tracked = known?.get(diagnostic);
      if (!tracked?.reported.isEqual(diagnostic.range)) {
        tracked = { reported: diagnostic.range, current: diagnostic.range };
      }
      next.set(diagnostic, tracked);
      return { diagnostic, range: tracked.current };
    });
    documents.set(doc, next);
    return result;
  }

  function applyEdit({ document, contentChanges }: TextDocumentChangeEvent): void {
    if (contentChanges.length === 0) return;
    const known = documents.get(document);
    if (!known?.size) return;
    const shift = createRangeShifter(contentChanges);
    for (const tracked of known.values()) {
      // Falling back to the reported range, rather than hiding the diagnostic, matters when the
      // edit leaves the problem in place: a source may not report an unchanged result again.
      tracked.current = shift(tracked.current) ?? tracked.reported;
    }
  }

  return { read, applyEdit };
}
