import { TagConfig } from "./types";

// Pure, vscode-independent comment scanner. It compiles a user tag list into a small set
// of regexes (once per settings change) and scans raw text in a single pass per layer
// (single-line comments + optional block comments), returning offset-derived positions.

export interface Position {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

export interface ScanMatch {
  tagIndex: number; // index into the source tags array
  message: string;
  // decoration range: delimiter→EOL (or the comment's closer) for single-line, tag→EOL for block lines
  range: Position;
  tagRange: Position; // the tag token itself
}

export interface Matcher {
  tags: TagConfig[];
  isWord: boolean[]; // per tag: true for word tags (TODO), false for symbol tags (!, ?, *)
  anyWord: RegExp; // finds any word tag, in a comment or not: a text without one has no word matches
  singleLine: RegExp;
  block: RegExp;
  blockInner: RegExp;
}

// strips trailing block-comment closers (*/, -->) from a single-line message. It only starts at
// the first of several spaces: starting at each of them is quadratic on long runs.
const TRAIL_RE = /(?<!\s)\s*(?:\*+\/|-->)\s*$/;

// what comes before the "//" of a URL: https://, file:///, url(//cdn.example.com)
const URL_PREFIX = "(?::|\\burl\\()\\/{0,2}";

// `#` or `--` opening a comment, see OPENERS
const HASH_OR_DASHES = "(?<![^\\s;])(?:#+|-{2,})(?=[ \\t])";

// Opening delimiters of a comment. `#` and `--` are common in code (#private, CSS ids and variables,
// i--), so they need a line start, a space or a ";" before them and a space after them; a run of them
// (`##`, `---`) is one delimiter. `//` is not a comment in a URL.
// `(?!\*)` keeps the second star of `/**` in the delimiter, so it is never read as a "*" tag.
const OPENERS = [`(?<!${URL_PREFIX})\\/\\/`, HASH_OR_DASHES, "<!--+", "\\/\\*+(?!\\*)"].join("|");

// a tag is a "word" tag when it begins with a letter or digit of any script (e.g. TODO, 要確認),
// as opposed to a "symbol" tag (e.g. !, ?, *)
const WORD_TAG_RE = /^[\p{L}\p{N}]/u;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isWordTag(tag: string): boolean {
  return WORD_TAG_RE.test(tag);
}

// Word tags may be followed by a colon or dash (but not the one starting a closing -->).
// What must follow the tag depends on its last character:
// - ASCII word character: not another one (TODOS), while `TODO修正` still matches
// - ":" or "-": anything, the tag brings its own delimiter
// - others (C++, TODO!, 要確認): a delimiter, as \b does not work after them
function wordBranch(tag: string): string {
  const last = tag.at(-1)!;
  let boundary = "(?=[\\s:：-]|$)";
  if (/\w/.test(last)) boundary = "\\b";
  else if (last === ":" || last === "-") boundary = "";
  return `(${escapeRegExp(tag)}${boundary}(?:[:：]|-(?!->))?)`;
}

// builds one alternation branch for the single-line matcher. Each branch contains exactly
// one capture group (the tag token), so branch index maps cleanly to tag index.
function singleLineBranch(tag: string): string {
  if (isWordTag(tag)) return wordBranch(tag);
  const esc = escapeRegExp(tag);
  // symbol tag: "!" may also sit at end-of-line (before a newline); others require space/tab/eol
  const eol = tag === "!" ? "[ \\t\\r\\n]" : "[ \\t]";
  return `(${esc})(?=${eol}|$)`;
}

function blockInnerBranch(tag: string): string {
  if (isWordTag(tag)) return wordBranch(tag);
  const esc = escapeRegExp(tag);
  return `(${esc})(?=\\s|$)`;
}

export function compileMatcher(configuredTags: TagConfig[]): Matcher {
  // an empty tag would match everywhere without consuming any text
  const tags = configuredTags.filter((t) => typeof t?.tag === "string" && t.tag.trim() !== "");
  const isWord = tags.map((t) => isWordTag(t.tag));
  const words = tags.filter((_, i) => isWord[i]).map((t) => escapeRegExp(t.tag));
  const anyWord = new RegExp(words.length > 0 ? words.join("|") : "(?!)", "i");
  const singleBranches = tags.map((t) => singleLineBranch(t.tag)).join("|");
  const innerBranches = tags.map((t) => blockInnerBranch(t.tag)).join("|");

  // no ^ anchor — also matches inline comments (e.g. `const x = 1; // TODO: fix`)
  // the `d` flag exposes capture-group offsets via `.indices`, letting us read the tag token's
  // exact start instead of re-searching the matched text (which mis-locates symbol tags when
  // the same char appears in the prefix decoration).
  // It stops at the tag: scanText finds the end itself, because reading to the end of the line
  // for every comment is quadratic on minified files.
  const singleLine = new RegExp(`(?:${OPENERS})[ \\t*!?]*(?:${singleBranches})`, "igd");
  // a leading star is always the line's decoration, never a "*" tag (`* * note` has both)
  const blockInner = new RegExp(
    `^[ \\t]*(?:\\*[ \\t]*|(?![ \\t*]))(?:${innerBranches})[ \\t]*(.*)`,
    "gimd",
  );
  // opening delimiter of a block comment; findBlocks looks for the closer. It may follow opening
  // punctuation, as in JSX `{/*`, but not a word, "/" or "*": `src/**` is a path.
  const block = /(?<=^|[ \t{([,;=])\/\*\*?/gm;

  return { tags, isWord, anyWord, singleLine, block, blockInner };
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  let idx = text.indexOf("\n");
  while (idx !== -1) {
    starts.push(idx + 1);
    idx = text.indexOf("\n", idx + 1);
  }
  return starts;
}

// maps an absolute offset to a {line, character} via binary search over line-start offsets.
// Equivalent to vscode TextDocument.positionAt for \n / \r\n line endings.
function positionAt(lineStarts: number[], offset: number): { line: number; character: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - lineStarts[lo] };
}

// finds which alternation branch matched: exactly one of groups 1..tagCount is defined.
// tagStart is the group's start offset within the exec'd string (from the `d` flag's .indices).
function pickTag(
  m: RegExpExecArray,
  tagCount: number,
): { tagIndex: number; tagText: string; tagStart: number } {
  for (let i = 1; i <= tagCount; i++) {
    if (m[i] !== undefined) return { tagIndex: i - 1, tagText: m[i], tagStart: m.indices![i]![0] };
  }
  return { tagIndex: -1, tagText: "", tagStart: -1 };
}

function span(lineStarts: number[], from: number, to: number): Position {
  const a = positionAt(lineStarts, from);
  const b = positionAt(lineStarts, to);
  return {
    startLine: a.line,
    startCharacter: a.character,
    endLine: b.line,
    endCharacter: b.character,
  };
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
// string prefixes that may touch an opening ' (Python r'', C++ L'', u8'', ...)
const QUOTE_PREFIX_RE = /(?:^|\W)(?:[bfru]{1,2}|l|u8)$/i;

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && WORD_CHAR_RE.test(c);
}

// what may precede a regex literal; after anything else a slash is a division, a path or a tag
const BEFORE_REGEX_RE =
  /(?:^|[=(,:;[!&|?{+*%~^-]|=>|(?:^|[^\w$.])(?:return|typeof|case|in|of|do|else|void|delete|throw|yield|await))$/;

interface CommentSpan {
  start: number; // offset of the opening delimiter
  close: number; // offset of the closing delimiter
}

interface Block extends CommentSpan {
  innerStart: number;
}

// Finds the next occurrence of a closer. Offsets must be passed in ascending order: the last
// result is reused while it is still ahead, so the text is searched once.
function createCloserFinder(text: string, closer: string) {
  let next = -1;
  return (from: number): number => {
    if (next < from) {
      const found = text.indexOf(closer, from);
      next = found < 0 ? Infinity : found;
    }
    return next;
  };
}

// Finds the comment that starts before an offset and is not closed before it. Offsets must be passed
// in ascending order, and comments may still be appended to between calls.
function createEnclosingFinder<T extends CommentSpan>(comments: readonly T[]) {
  let next = 0;
  return (offset: number): T | undefined => {
    while (next < comments.length && comments[next].close < offset) next++;
    const comment = comments.at(next);
    return comment && comment.start < offset ? comment : undefined;
  };
}

// Finds the string literal around an offset, looking at that offset's line only. The scanner does
// not know the language, so it only trusts quotes that are closed on the same line and ignores
// apostrophes (don't) and quotes in regex literals; when in doubt the text is treated as not being
// a string. Quotes in a block or HTML comment only pair up with each other, never with the code after
// it. The expressions of a template literal are code, only its text is a string. Multi-line literals are
// not recognized. Offsets must be passed in ascending order: the position within the line is kept
// between calls so that a long line is walked once.
// endAt: the offset just after the literal containing `offset`, or -1 when it is not in a literal.
// inLineComment: whether the offset last passed to endAt is inside a `//`, `#` or `--` comment.
// blocks, htmlComments: the comments starting before the line of the offset, in ascending order.
function createStringFinder(
  text: string,
  lineStarts: number[],
  blocks: readonly Block[],
  htmlComments: readonly CommentSpan[],
) {
  const blockCloserAt = createCloserFinder(text, "*/");
  const htmlCloserAt = createCloserFinder(text, "-->");
  const blockAround = createEnclosingFinder(blocks);
  const htmlCommentAround = createEnclosingFinder(htmlComments);
  let line = -1;
  let lineEnd = 0;
  let pos = 0;
  let commentClose = -1; // closer on this line of the block or HTML comment around pos, or -1
  let commentEnd = -1; // offset just after that closer
  let lineComment = false; // whether a line comment starts before pos on this line
  // the template literals whose expressions are around pos, innermost last
  const templates: { close: number; braces: number }[] = [];
  const unclosed = new Set<string>(); // delimiters with no closer left on this line
  // sticky: tested at pos
  const lineCommentRe = new RegExp(`(?<!${URL_PREFIX})\\/\\/|${HASH_OR_DASHES}`, "iy");

  function opensLineComment(): boolean {
    lineCommentRe.lastIndex = pos;
    return lineCommentRe.test(text);
  }

  function opensString(at: number): boolean {
    if (text[at] !== "'" || !isWordChar(text[at - 1])) return true;
    return QUOTE_PREFIX_RE.test(text.slice(Math.max(0, at - 3), at));
  }

  function enterComment(close: number, closerLength: number) {
    if (close >= lineEnd) return;
    commentClose = close;
    commentEnd = close + closerLength;
    unclosed.clear();
  }

  // where a literal opened at pos must be closed at the latest
  function closeLimit(): number {
    return commentClose >= 0 ? commentClose : (templates.at(-1)?.close ?? lineEnd);
  }

  function findClose(open: number): number {
    const quote = text[open];
    const limit = closeLimit();
    for (let i = open + 1; i < limit; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === quote) {
        const apostrophe = quote === "'" && isWordChar(text[i - 1]) && isWordChar(text[i + 1]);
        if (!apostrophe) return i;
      }
    }
    return -1;
  }

  function opensRegex(at: number): boolean {
    let before = at;
    while (before > lineStarts[line] && /\s/.test(text[before - 1])) before--;
    // long enough for the longest keyword and the character before it
    return BEFORE_REGEX_RE.test(text.slice(Math.max(lineStarts[line], before - 8), before));
  }

  function findRegexClose(open: number): number {
    let inClass = false;
    for (let i = open + 1; i < lineEnd; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) return i;
    }
    return -1;
  }

  // like findClose for a template literal in code, skipping its expressions
  function findTemplateClose(open: number): number {
    const limit = closeLimit();
    const braces: number[] = []; // open braces of each expression around i
    let inText = true;
    for (let i = open + 1; i < limit; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (inText) {
        if (c === "`") {
          if (braces.length === 0) return i;
          inText = false; // back in the expression around a nested template
        } else if (c === "$" && text[i + 1] === "{") {
          braces.push(0);
          inText = false;
          i++;
        }
      } else if (c === "`") inText = true;
      else if (c === "{") braces[braces.length - 1]++;
      else if (c === "}") {
        if (braces[braces.length - 1]-- === 0) {
          braces.pop();
          inText = true;
        }
      } else if (c === '"' || c === "'") {
        if (opensString(i)) i = Math.max(i, findClose(i));
      } else if (c === "/") {
        if (text[i + 1] === "/") return -1; // a line comment hides the rest of the line
        if (text[i + 1] === "*") {
          i += 2;
          while (i < limit && !text.startsWith("*/", i)) i++;
          i++;
        } else if (opensRegex(i)) i = Math.max(i, findRegexClose(i));
      }
    }
    return -1;
  }

  // the offset just after the piece of template text starting at `from`: past "${" or the closer
  function templateTextEnd(from: number, close: number): number {
    for (let i = from; i < close; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "$" && text[i + 1] === "{") return i + 2;
    }
    return close + 1;
  }

  // handles the slash at pos: moves pos to the end of a regex literal that ends before offset, or
  // notes the closer of a block comment or the start of a line comment
  function readSlash(offset: number) {
    const next = text[pos + 1];
    if (next === "*") {
      enterComment(blockCloserAt(pos + 2), 2);
      pos++;
    } else if (next === "/") {
      if (opensLineComment()) lineComment = true;
    } else if (!unclosed.has("/") && opensRegex(pos)) {
      const close = findRegexClose(pos);
      if (close < 0) unclosed.add("/");
      else if (close < offset) pos = close;
    }
  }

  function endAt(offset: number): number {
    const at = positionAt(lineStarts, offset).line;
    if (at !== line) {
      line = at;
      pos = lineStarts[at];
      lineEnd = lineStarts[at + 1] ?? text.length;
      unclosed.clear();
      templates.length = 0;
      commentClose = -1;
      lineComment = false;
      const block = blockAround(pos);
      const htmlComment = htmlCommentAround(pos);
      if (block) enterComment(block.close, 2);
      else if (htmlComment) enterComment(htmlComment.close, 3);
    }
    while (pos < offset) {
      if (commentClose >= 0 && pos >= commentClose) {
        pos = commentEnd;
        commentClose = -1;
        unclosed.clear();
        continue;
      }
      const c = text[pos];
      const template = commentClose < 0 ? templates.at(-1) : undefined;
      if (c === "\\") pos++;
      else if (c === "/" && commentClose < 0) readSlash(offset);
      else if ((c === "#" || c === "-") && commentClose < 0) {
        if (!template && opensLineComment()) lineComment = true;
      } else if (c === "<" && commentClose < 0 && text.startsWith("<!--", pos)) {
        enterComment(htmlCloserAt(pos + 4), 3);
        pos += 3;
      } else if (c === "`" && commentClose < 0 && !unclosed.has(c)) {
        const close = findTemplateClose(pos);
        if (close < 0) unclosed.add(c);
        else if (close < offset) pos = close;
        else {
          const end = templateTextEnd(pos + 1, close);
          if (end > offset) return end;
          templates.push({ close, braces: 0 });
          unclosed.clear();
          pos = end;
          continue;
        }
      } else if (template && c === "{") template.braces++;
      else if (template && c === "}" && template.braces > 0) template.braces--;
      else if (template && c === "}") {
        const end = templateTextEnd(pos + 1, template.close);
        if (end > offset) return end;
        if (end > template.close) templates.pop();
        unclosed.clear();
        pos = end;
        continue;
      } else if ((c === '"' || c === "'" || c === "`") && !unclosed.has(c) && opensString(pos)) {
        const close = findClose(pos);
        if (close > offset) return close + 1;
        if (close < 0) unclosed.add(c);
        else pos = close;
      }
      pos++;
    }
    return -1;
  }

  return { endAt, inLineComment: () => lineComment };
}

function findHtmlComments(text: string): CommentSpan[] {
  const comments: CommentSpan[] = [];
  let start = text.indexOf("<!--");
  while (start >= 0) {
    const close = text.indexOf("-->", start + 4);
    if (close < 0) break;
    comments.push({ start, close });
    start = text.indexOf("<!--", close + 3);
  }
  return comments;
}

// the block comments of the text, leaving out delimiters inside string literals and line comments
function findBlocks(
  text: string,
  lineStarts: number[],
  blockRe: RegExp,
  htmlComments: readonly CommentSpan[],
): Block[] {
  const blocks: Block[] = [];
  const strings = createStringFinder(text, lineStarts, blocks, htmlComments);
  const closerAt = createCloserFinder(text, "*/");
  blockRe.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text)) !== null) {
    const start = m.index;
    const stringEnd = strings.endAt(start);
    if (strings.inLineComment()) {
      blockRe.lastIndex = lineStarts[positionAt(lineStarts, start).line + 1] ?? text.length;
      continue;
    }
    if (stringEnd >= 0) {
      blockRe.lastIndex = stringEnd; // a real comment may follow the string
      continue;
    }
    const close = closerAt(start + 2);
    if (close === Infinity) break;
    // the second star of an empty comment belongs to its closer
    blocks.push({ start, innerStart: Math.min(start + m[0].length, close), close });
    blockRe.lastIndex = close + 2;
  }
  return blocks;
}

// V8 represents a substring of 13 or more characters as a view that keeps the whole source string
// alive. Copies s so that keeping it does not keep the text it was cut from.
export function detach(s: string): string {
  return s.length < 13 ? s : ` ${s}`.slice(1);
}

export function scanText(text: string, matcher: Matcher, multiline: boolean): ScanMatch[] {
  const results: ScanMatch[] = [];
  if (matcher.tags.length === 0) return results;
  // single Set deduplicates between the single-line pass and the block pass, so a tag written
  // on a block's opening line (e.g. `/* TODO: foo` ... `*/`) is reported once, not twice.
  const used = new Set<number>();
  const lineStarts = buildLineStarts(text);
  const tagCount = matcher.tags.length;

  const slre = matcher.singleLine;
  slre.lastIndex = 0;
  const htmlComments = findHtmlComments(text);
  const blocks = findBlocks(text, lineStarts, matcher.block, htmlComments);
  const strings = createStringFinder(text, lineStarts, blocks, htmlComments);
  const blockAround = createEnclosingFinder(blocks);
  const blockCloserAt = createCloserFinder(text, "*/");
  const htmlCloserAt = createCloserFinder(text, "-->");
  let m: RegExpExecArray | null;
  while ((m = slre.exec(text)) !== null) {
    const { tagIndex, tagText, tagStart } = pickTag(m, tagCount);
    if (tagIndex < 0) continue;
    if (!multiline) {
      const block = blockAround(m.index);
      if (block && text.slice(block.innerStart, block.close).includes("\n")) {
        slre.lastIndex = block.close + 2;
        continue;
      }
    }
    const stringEnd = strings.endAt(m.index);
    if (stringEnd >= 0) {
      slre.lastIndex = stringEnd; // a real comment may follow the string
      continue;
    }

    const tagOffset = tagStart; // exec runs over the whole text, so this is already absolute
    const messageStart = tagOffset + tagText.length;
    const { line } = positionAt(lineStarts, m.index);
    let end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
    if (text[end - 1] === "\r") end--;

    const isBlock = m[0].startsWith("/*");
    if (isBlock || m[0].startsWith("<!--")) {
      const closeAt = (isBlock ? blockCloserAt : htmlCloserAt)(messageStart);
      if (closeAt < end) {
        // what follows the comment is code, possibly with further comments
        end = closeAt + (isBlock ? 2 : 3);
      } else if (isBlock && !multiline) {
        slre.lastIndex = end; // opening line of a multi-line block
        continue;
      }
    }
    slre.lastIndex = end;

    if (used.has(tagOffset)) continue;
    used.add(tagOffset);

    let message = text.slice(messageStart, end).trim().replace(TRAIL_RE, "");
    if (!message) message = tagText;

    results.push({
      tagIndex,
      message: detach(message),
      range: span(lineStarts, m.index, end),
      tagRange: span(lineStarts, tagOffset, messageStart),
    });
  }

  if (!multiline) return results;

  for (const { innerStart: baseOffset, close } of blocks) {
    const inner = text.slice(baseOffset, close);
    if (!inner.includes("\n")) continue; // single-line blocks are handled by the single-line pass

    const innerRe = matcher.blockInner;
    innerRe.lastIndex = 0;
    let im: RegExpExecArray | null;
    while ((im = innerRe.exec(inner)) !== null) {
      const { tagIndex, tagText, tagStart } = pickTag(im, tagCount);
      if (tagIndex < 0) continue;
      const tagOffset = baseOffset + tagStart; // tagStart is relative to `inner`
      if (used.has(tagOffset)) continue;
      used.add(tagOffset);

      let message = (im[tagCount + 1] ?? "").trim();
      if (!message) message = tagText;

      results.push({
        tagIndex,
        message: detach(message),
        range: span(lineStarts, tagOffset, baseOffset + im.index + im[0].length),
        tagRange: span(lineStarts, tagOffset, tagOffset + tagText.length),
      });
    }
  }

  return results;
}

// converts a VS Code-style glob (** * ? {a,b} [a-z] [!a]) into an anchored RegExp. Paths are matched
// with forward slashes. Callers pass workspace-relative paths (workspace.asRelativePath) so
// that a pattern such as `src/gen/**` behaves the same as in workspace.findFiles' exclude.
export function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/\\/g, "/");
  let re = "";
  let depth = 0;
  let i = 0;
  while (i < g.length) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          re += "(?:.*/)?"; // **/ → any number of leading path segments (including none)
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*"; // * → within a single segment
        i += 1;
      }
    } else if (c === "?") {
      re += "[^/]";
      i += 1;
    } else if (c === "[") {
      const negated = g[i + 1] === "!" || g[i + 1] === "^";
      const start = i + (negated ? 2 : 1);
      const close = g.indexOf("]", start + 1); // a "]" right after the opening is part of the class
      if (close < 0) throw new SyntaxError(`Unclosed "[" in glob pattern: ${glob}`);
      const chars = g.slice(start, close).replace(/[\]\\^[]/g, "\\$&");
      re += `(?!/)[${negated ? "^" : ""}${chars}]`; // never matches a separator, like * and ?
      i = close + 1;
    } else if (c === "{") {
      re += "(?:";
      depth += 1;
      i += 1;
    } else if (c === "}" && depth > 0) {
      re += ")";
      depth -= 1;
      i += 1;
    } else if (c === "," && depth > 0) {
      re += "|";
      i += 1;
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  if (depth > 0) throw new SyntaxError(`Unclosed "{" in glob pattern: ${glob}`);
  return new RegExp(`^${re}$`);
}

// compiles user-supplied globs, setting aside the ones that are not valid patterns
export function compileGlobs(globs: readonly unknown[]): {
  res: RegExp[];
  valid: string[];
  invalid: string[];
} {
  const res: RegExp[] = [];
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const glob of globs) {
    if (typeof glob !== "string") {
      invalid.push(JSON.stringify(glob));
      continue;
    }
    try {
      res.push(globToRegExp(glob));
      valid.push(glob);
    } catch {
      invalid.push(glob);
    }
  }
  return { res, valid, invalid };
}

export function isExcluded(path: string, excludeRes: RegExp[]): boolean {
  const p = path.replace(/\\/g, "/");
  return excludeRes.some((re) => re.test(p));
}

// like isExcluded, but a pattern that matches a folder also excludes everything below it, as in
// workspace.findFiles
export function isPathExcluded(path: string, excludeRes: RegExp[]): boolean {
  let p = path.replace(/\\/g, "/");
  while (p) {
    if (isExcluded(p, excludeRes)) return true;
    const slash = p.lastIndexOf("/");
    if (slash < 0) break;
    p = p.slice(0, slash);
  }
  return false;
}
