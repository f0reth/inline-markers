import * as assert from "node:assert";

import {
  compileGlobs,
  compileMatcher,
  detach,
  globToRegExp,
  isExcluded,
  isWordTag,
  scanText,
  ScanMatch,
} from "../comment-scanner";
import { TagConfig } from "../types";
import { retainedBytes } from "./heap";

const TAGS: TagConfig[] = [
  { tag: "TODO", color: "#FF8C00" },
  { tag: "FIXME", color: "#FFB6C1" },
  { tag: "!", color: "#FF2D00" },
  { tag: "?", color: "#3498DB" },
  { tag: "*", color: "#98C379" },
];

const matcher = compileMatcher(TAGS);

function scan(text: string, multiline = true): ScanMatch[] {
  return scanText(text, matcher, multiline);
}

suite("comment-scanner — isWordTag", () => {
  test("word tags begin with an alphanumeric character", () => {
    assert.strictEqual(isWordTag("TODO"), true);
    assert.strictEqual(isWordTag("BUG"), true);
    assert.strictEqual(isWordTag("0xCAFE"), true);
  });

  test("symbol tags do not", () => {
    assert.strictEqual(isWordTag("!"), false);
    assert.strictEqual(isWordTag("?"), false);
    assert.strictEqual(isWordTag("*"), false);
  });
});

suite("comment-scanner — single-line scanning", () => {
  test("// TODO: fix this → todo (index 0), message stripped", () => {
    const r = scan("// TODO: fix this");
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].tagIndex, 0);
    assert.strictEqual(r[0].message, "fix this");
  });

  test("// FIXME: broken → fixme (index 1)", () => {
    const r = scan("// FIXME: broken");
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].tagIndex, 1);
  });

  test("symbol tags ! ? * map to indices 2/3/4", () => {
    assert.strictEqual(scan("// ! important")[0].tagIndex, 2);
    assert.strictEqual(scan("// ? wondering")[0].tagIndex, 3);
    assert.strictEqual(scan("// * highlight")[0].tagIndex, 4);
  });

  test("supports #, --, <!-- and /* delimiters", () => {
    assert.strictEqual(scan("# TODO: py").length, 1);
    assert.strictEqual(scan("-- TODO: sql").length, 1);
    assert.strictEqual(scan("<!-- TODO: html -->").length, 1);
    assert.strictEqual(scan("/* TODO: block */").length, 1);
  });

  test("is case insensitive", () => {
    assert.strictEqual(scan("// todo: lower")[0].tagIndex, 0);
  });

  test("inline comment after code is detected", () => {
    const r = scan("const x = 1; // TODO: fix");
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].tagIndex, 0);
    assert.strictEqual(r[0].range.startLine, 0);
  });

  test("plain text without a comment prefix is ignored", () => {
    assert.strictEqual(scan("just a regular line").length, 0);
    assert.strictEqual(scan("some todo in text").length, 0);
  });

  test("trailing */ and --> are stripped from the message", () => {
    assert.strictEqual(scan("/* TODO: fix */")[0].message, "fix");
    assert.strictEqual(scan("<!-- TODO: html -->")[0].message, "html");
  });

  test("empty message falls back to the tag token", () => {
    assert.strictEqual(scan("// TODO")[0].message, "TODO");
    assert.strictEqual(scan("// !")[0].message, "!");
  });

  test("! at end of line (before newline) is matched", () => {
    const r = scan("// !\nnext line");
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].tagIndex, 2);
  });

  test("symbol tag immediately followed by a word is not matched", () => {
    assert.strictEqual(scan("// !important").length, 0);
    assert.strictEqual(scan("// ?something").length, 0);
  });

  test("glob-like lines do not match the * tag", () => {
    assert.strictEqual(scan("**/*.ts").length, 0);
    assert.strictEqual(scan("* item").length, 0);
  });
});

suite("comment-scanner — offsets / line index", () => {
  test("range.startLine reflects the line of the match", () => {
    const r = scan("const x = 1;\n// TODO: fix this");
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].range.startLine, 1);
    assert.strictEqual(r[0].range.startCharacter, 0);
  });

  test("tagRange covers exactly the tag token", () => {
    const r = scan("// TODO: fix");
    // "// " = 3 chars, tag "TODO:" spans 5 chars
    assert.strictEqual(r[0].tagRange.startCharacter, 3);
    assert.strictEqual(r[0].tagRange.endCharacter, 8);
  });

  test("handles \\r\\n line endings", () => {
    const r = scan("a\r\n// TODO: x");
    assert.strictEqual(r[0].range.startLine, 1);
    assert.strictEqual(r[0].range.startCharacter, 0);
  });

  test("symbol tag offset is the matched tag, not a duplicate char in the prefix", () => {
    // the prefix decoration '*' (col 3) must not be mistaken for the real tag '*' (col 5)
    const r = scan("// * * note");
    const star = r.find((x) => x.tagIndex === 4)!;
    assert.strictEqual(star.tagRange.startCharacter, 5);
    assert.strictEqual(star.message, "note");
  });

  test("JSDoc leading '*' is not mistaken for the symbol tag", () => {
    // on line " * * note" the leading decoration '*' (col 1) must not shadow the tag '*' (col 3)
    const r = scan("/**\n * * note\n */");
    const star = r.find((x) => x.tagIndex === 4 && x.tagRange.startLine === 1)!;
    assert.strictEqual(star.tagRange.startCharacter, 3);
  });
});

suite("comment-scanner — block comments", () => {
  test("tag inside /* */ block is detected", () => {
    const r = scan("/*\n * TODO: implement\n */");
    assert.ok(r.some((x) => x.tagIndex === 0 && x.message === "implement"));
  });

  test("tag inside /** */ JSDoc block is detected", () => {
    const r = scan("/**\n * FIXME: document this\n */");
    assert.ok(r.some((x) => x.tagIndex === 1));
  });

  test("multiline=false ignores block-only tags", () => {
    assert.strictEqual(scan("/*\n * TODO: inside\n */", false).length, 0);
  });

  test("tag on a block opening line is reported once (not double-counted)", () => {
    const r = scan("/* TODO: open\n * more\n */");
    const todos = r.filter((x) => x.tagIndex === 0);
    assert.strictEqual(todos.length, 1);
  });

  test("block start-line tag absolute offset matches single-line scanning", () => {
    const text = "/*\n * TODO: x\n */";
    const r = scan(text);
    const todo = r.find((x) => x.tagIndex === 0)!;
    // "T" of TODO sits at offset 6: /,*,\n,space,*,space,T
    assert.strictEqual(todo.tagRange.startLine, 1);
    assert.strictEqual(todo.tagRange.startCharacter, 3);
  });
});

suite("comment-scanner — empty / multiple", () => {
  test("empty text → no matches", () => {
    assert.deepStrictEqual(scan(""), []);
  });

  test("multiple inline comments on separate lines", () => {
    const r = scan("const a=1; // TODO: a\nconst b=2; // FIXME: b\nconst c=3; // ! c");
    assert.strictEqual(r.length, 3);
    assert.deepStrictEqual(
      r.map((x) => x.tagIndex),
      [0, 1, 2],
    );
  });
});

suite("comment-scanner — custom tags", () => {
  test("user-defined tags respect array order and word/symbol classification", () => {
    const custom = compileMatcher([
      { tag: "NOTE", color: "#fff" },
      { tag: "@", color: "#000" },
    ]);
    const r = scanText("// NOTE: hello\n// @ marker", custom, true);
    assert.strictEqual(r.length, 2);
    assert.strictEqual(r[0].tagIndex, 0);
    assert.strictEqual(r[1].tagIndex, 1);
    assert.strictEqual(custom.isWord[0], true);
    assert.strictEqual(custom.isWord[1], false);
  });

  test("regex-special characters in a tag are escaped", () => {
    const custom = compileMatcher([{ tag: "[x]", color: "#000" }]);
    assert.strictEqual(scanText("// [x] note", custom, true).length, 1);
    assert.strictEqual(scanText("// y note", custom, true).length, 0);
  });
});

suite("comment-scanner — globToRegExp", () => {
  test("**/*.md matches files at any depth", () => {
    const re = globToRegExp("**/*.md");
    assert.ok(re.test("readme.md"));
    assert.ok(re.test("docs/readme.md"));
    assert.ok(re.test("/c:/proj/docs/a.md"));
    assert.ok(!re.test("readme.txt"));
  });

  test("* stays within a single path segment", () => {
    const re = globToRegExp("src/*.ts");
    assert.ok(re.test("src/a.ts"));
    assert.ok(!re.test("src/sub/a.ts"));
  });

  test("? matches a single non-slash character", () => {
    const re = globToRegExp("a?c");
    assert.ok(re.test("abc"));
    assert.ok(!re.test("ac"));
    assert.ok(!re.test("a/c"));
  });

  test("{a,b} alternation", () => {
    const re = globToRegExp("**/*.{md,mdx}");
    assert.ok(re.test("a.md"));
    assert.ok(re.test("docs/a.mdx"));
    assert.ok(!re.test("a.ts"));
  });

  test("regex special characters are treated literally", () => {
    const re = globToRegExp("a.b");
    assert.ok(re.test("a.b"));
    assert.ok(!re.test("axb"));
  });

  test("backslash paths are normalized to forward slashes", () => {
    const re = globToRegExp("**/*.md");
    assert.ok(re.test("C:\\proj\\a.md"));
  });
});

suite("comment-scanner — isExcluded", () => {
  test("returns true when any glob matches", () => {
    const res = ["**/*.md", "**/*.mdx"].map(globToRegExp);
    assert.strictEqual(isExcluded("/p/readme.md", res), true);
    assert.strictEqual(isExcluded("/p/a.mdx", res), true);
    assert.strictEqual(isExcluded("/p/a.ts", res), false);
  });

  test("empty glob list excludes nothing", () => {
    assert.strictEqual(isExcluded("/p/a.md", []), false);
  });
});

suite("comment-scanner — empty tags", () => {
  test("no usable tag → no matches, and the scan ends", () => {
    for (const tags of [[], [{ tag: "", color: "#fff" }], [{ tag: " ", color: "#fff" }]]) {
      assert.deepStrictEqual(scanText("/*\ntext\n*/\n// x", compileMatcher(tags), true), []);
    }
  });

  test("empty tags are dropped and the others keep working", () => {
    const custom = compileMatcher([{ tag: "", color: "#fff" }, TAGS[0]]);
    const r = scanText("/*\n * TODO: x\n */", custom, true);
    assert.deepStrictEqual(
      r.map((x) => custom.tags[x.tagIndex].tag),
      ["TODO"],
    );
  });
});

suite("comment-scanner — string literals", () => {
  const messages = (text: string) => scan(text).map((x) => x.message);

  test("tags inside a string closed on the same line are ignored", () => {
    assert.deepStrictEqual(messages('const m = "// TODO: example";'), []);
    assert.deepStrictEqual(messages("const m = '# TODO: example';"), []);
    assert.deepStrictEqual(messages("const m = `/* TODO: example */`;"), []);
    assert.deepStrictEqual(messages("m = r'# TODO: example'"), []);
    assert.deepStrictEqual(messages('const m = "a \\" // TODO: example";'), []);
  });

  test("a comment after a string is detected", () => {
    assert.deepStrictEqual(messages('const m = "a"; // TODO: real'), ["real"]);
    assert.deepStrictEqual(messages('const m = "// TODO: no"; // FIXME: real'), ["real"]);
    assert.deepStrictEqual(messages('const m = "a \\\\"; // TODO: say "x"'), ['say "x"']);
  });

  test("apostrophes and unclosed quotes do not hide a comment", () => {
    assert.deepStrictEqual(messages("<p>don't</p> <!-- TODO: isn't -->"), ["isn't"]);
    assert.deepStrictEqual(messages("fn f(x: &'a str) { // TODO: don't"), ["don't"]);
    assert.deepStrictEqual(messages('" // TODO: real'), ["real"]);
  });

  test("block delimiters inside strings do not form a block comment", () => {
    assert.deepStrictEqual(messages('const s = " /* TODO: fake";\nconst t = " */";'), []);
    assert.deepStrictEqual(messages('const s = " /* ";\n// TODO: a\nTODO: b\nconst t = " */";'), [
      "a",
    ]);
    // a real block after the string is still found, on the same line or below
    assert.deepStrictEqual(messages('f(" /* "); /*\n * TODO: real\n */'), ["real"]);
    assert.deepStrictEqual(messages('f(" /* ");\n/*\n * TODO: real\n */'), ["real"]);
  });

  test("quotes in a regex literal do not hide a comment", () => {
    assert.deepStrictEqual(messages('const re = /"/g; // TODO: replace "x"'), ['replace "x"']);
    assert.deepStrictEqual(messages("s.split(/[/']/); // TODO: the 'x'"), ["the 'x'"]);
    assert.deepStrictEqual(messages('return /\\/"/; // TODO: say "x"'), ['say "x"']);
    assert.deepStrictEqual(messages('x => /"/.test(x) // TODO: say "x"'), ['say "x"']);
  });

  test("slashes that are not regex literals do not reveal a string", () => {
    assert.deepStrictEqual(messages('a = b / c + "/ # TODO: no"'), []);
    assert.deepStrictEqual(messages('<b></b> "</b> # TODO: no"'), []);
    assert.deepStrictEqual(messages('cp src/* "# TODO: no"'), []);
  });

  test("quotes in a preceding block comment do not hide a comment", () => {
    assert.deepStrictEqual(messages('/* 5" */ f(); // TODO: say "x"'), ['say "x"']);
    assert.deepStrictEqual(messages('/*\n 5" */ f(); // TODO: say "x"'), ['say "x"']);
    assert.deepStrictEqual(messages('/* TODO: 5" */ f(); // TODO: "b"'), ['5"', '"b"']);
    // strings quoted inside a comment are still strings
    assert.deepStrictEqual(messages('/**\n * e.g. "// TODO: no"\n */'), []);
  });

  test("comments in template literal expressions are detected", () => {
    assert.deepStrictEqual(messages("const a = `val: ${ /* TODO: real */ x }`;"), ["real"]);
    assert.deepStrictEqual(messages("`${ /* TODO: a */ x } # TODO: no ${ /* FIXME: b */ y }`"), [
      "a",
      "b",
    ]);
    assert.deepStrictEqual(messages("`${ `${ /* TODO: a */ x } # TODO: no` } # TODO: no`"), ["a"]);
    assert.deepStrictEqual(messages("`${ { a: {} } } # TODO: no`; // FIXME: b"), ["b"]);
  });

  test("the text and the strings of a template literal are still strings", () => {
    assert.deepStrictEqual(messages("`${x} // TODO: no`"), []);
    assert.deepStrictEqual(messages("`\\${ /* TODO: no */ }`"), []);
    assert.deepStrictEqual(messages("`${ f('/* TODO: no */') }`"), []);
    assert.deepStrictEqual(messages("`${ '}' } # TODO: no`"), []);
    assert.deepStrictEqual(messages("`${ s.replace(/[`}]/g, '') } # TODO: no`"), []);
    assert.deepStrictEqual(messages("`${ /* ` } */ x } # TODO: no`"), []);
  });

  test("quotes in an HTML comment do not hide a following comment", () => {
    assert.deepStrictEqual(messages('<!-- TODO: use " --> <p></p> <!-- FIXME: "ok" -->'), [
      'use "',
      '"ok"',
    ]);
    assert.deepStrictEqual(messages('<!--\n 5" --> <p></p> <!-- FIXME: "ok" -->'), ['"ok"']);
    // strings containing HTML comment delimiters are still strings
    assert.deepStrictEqual(messages('const s = "<!-- --> # TODO: no";'), []);
    assert.deepStrictEqual(messages('const s = "--> # TODO: no";'), []);
  });

  test("an empty block comment does not extend to the next closer", () => {
    assert.deepStrictEqual(messages("/**/\nTODO: code\n/* x */"), []);
  });
});

suite("comment-scanner — comment boundaries", () => {
  for (const [name, eol] of [
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ]) {
    test(`a tag without text does not swallow the next line (${name})`, () => {
      const r = scan(["/**", " * TODO:", " * FIXME: fix", " */"].join(eol));
      assert.deepStrictEqual(
        r.map((x) => [x.tagIndex, x.message, x.range.startLine, x.range.endLine]),
        [
          [0, "TODO:", 1, 1],
          [1, "fix", 2, 2],
        ],
      );
    });

    test(`! at end of line is matched (${name})`, () => {
      assert.strictEqual(scan(`// !${eol}next`).length, 1);
    });
  }

  test("JSDoc decoration stars are not * tags", () => {
    assert.deepStrictEqual(scan("/**\n * regular\n *\n * more\n **/"), []);
    assert.deepStrictEqual(scan("/** regular */"), []);
    assert.deepStrictEqual(scan("/** regular\n * more\n */"), []);
    assert.strictEqual(scan("/** * note */")[0].message, "note");
  });

  test("multiline=false ignores the opening line of a multi-line block only", () => {
    assert.strictEqual(scan("/* TODO: fix\n */", false).length, 0);
    assert.strictEqual(scan("/* TODO: fix */", false).length, 1);
  });

  test("multiline=false ignores comments nested in a multi-line block", () => {
    const messages = (text: string) => scan(text, false).map((x) => x.message);
    assert.deepStrictEqual(messages("/*\n * // TODO: example\n */"), []);
    assert.deepStrictEqual(messages("/* # TODO: a\n # TODO: b\n # TODO: c */ // FIXME: d"), ["d"]);
    assert.deepStrictEqual(messages("/* // TODO: a */"), ["a"]);
    // a delimiter in a line comment does not open a block
    assert.deepStrictEqual(messages("// matches /* only\n// TODO: a\n/* b */"), ["a"]);
  });

  test("message and range stop at the comment's closer", () => {
    const [block] = scan("/* TODO: fix */ const y = 1;");
    assert.strictEqual(block.message, "fix");
    assert.strictEqual(block.range.endCharacter, 15);
    const [html] = scan("<!-- TODO: fix --><b>");
    assert.strictEqual(html.message, "fix");
    assert.strictEqual(html.range.endCharacter, 18);
    assert.strictEqual(scan("<!-- TODO-->")[0].message, "TODO");
  });

  test("a comment following a closed block on the same line is detected", () => {
    assert.deepStrictEqual(
      scan("/* TODO: a */ f(); // FIXME: b").map((x) => x.message),
      ["a", "b"],
    );
  });
});

suite("comment-scanner — compileGlobs", () => {
  test("invalid patterns are set aside and the others compiled", () => {
    const { res, valid, invalid } = compileGlobs(["src/{foo", "**/*.md", null]);
    assert.deepStrictEqual(valid, ["**/*.md"]);
    assert.deepStrictEqual(invalid, ["src/{foo", "null"]);
    assert.strictEqual(isExcluded("a.md", res), true);
  });
});

suite("comment-scanner — word tag boundaries", () => {
  const messages = (tag: string, text: string) =>
    scanText(text, compileMatcher([{ tag, color: "#fff" }]), true).map((x) => x.message);

  test("tags ending in a symbol need a delimiter after them", () => {
    assert.deepStrictEqual(messages("C++", "// C++ note"), ["note"]);
    assert.deepStrictEqual(messages("TODO!", "// TODO!: fix"), ["fix"]);
    assert.deepStrictEqual(messages("TODO!", "/*\n * TODO!\n */"), ["TODO!"]);
    assert.deepStrictEqual(messages("C++", "// C++17"), []);
  });

  test("tags ending in their own delimiter match with or without a space", () => {
    assert.deepStrictEqual(messages("TODO:", "// TODO: a\n// TODO:b"), ["a", "b"]);
  });

  test("non-ASCII tags are word tags delimited by a space or colon", () => {
    assert.strictEqual(isWordTag("要確認"), true);
    assert.deepStrictEqual(messages("要確認", "// 要確認: a\n// 要確認：b\n// 要確認 c"), [
      "a",
      "b",
      "c",
    ]);
    assert.deepStrictEqual(messages("確認", "// 確認する"), []);
  });

  test("ASCII tags still match when non-ASCII text follows directly", () => {
    assert.deepStrictEqual(messages("TODO", "// TODO修正"), ["修正"]);
    assert.deepStrictEqual(messages("TODO", "// TODOS"), []);
  });
});

suite("comment-scanner — memory", () => {
  test("detach returns an equal string", () => {
    for (const s of [
      "",
      "short",
      "exactly 13 ch",
      "a longer message, 要確認 😀",
      "lone \ud83d surrogate",
    ]) {
      assert.strictEqual(detach(s), s);
    }
  });

  test("matches do not keep the scanned text alive", async () => {
    const filler = "const value = 1;\n".repeat(60_000); // about 1 MB
    const bytes = await retainedBytes(() =>
      Array.from({ length: 20 }, (_, i) =>
        scan(
          `// TODO: a message long enough ${i}\n/**\n * FIXME: another long message ${i}\n */\n${filler}`,
        ),
      ),
    );
    assert.ok(bytes < 5_000_000, `${bytes} bytes retained`);
  });
});

suite("comment-scanner — anyWord", () => {
  test("finds word tags in any case, and only those", () => {
    assert.strictEqual(matcher.anyWord.test("// todo: a"), true);
    assert.strictEqual(matcher.anyWord.test("/*\n * FixMe\n */"), true);
    assert.strictEqual(matcher.anyWord.test("// ! a\n// ? b"), false);
  });

  test("never matches without word tags", () => {
    for (const tags of [[], [{ tag: "!", color: "#fff" }]]) {
      assert.strictEqual(compileMatcher(tags).anyWord.test("// ! TODO"), false);
    }
  });

  test("tags are taken literally", () => {
    const { anyWord } = compileMatcher([{ tag: "C++", color: "#fff" }]);
    assert.strictEqual(anyWord.test("// c++ note"), true);
    assert.strictEqual(anyWord.test("// CCC"), false);
  });
});
