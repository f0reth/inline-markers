import * as assert from "node:assert";

import { createUnderAny, under } from "../uri";

suite("uri — createUnderAny", () => {
  const uris = [
    "file:///src",
    "file:///src/a.ts",
    "file:///src/nested/b.ts",
    "file:///src2/a.ts",
    "file:///sr",
    "file:///",
    "untitled:Untitled-1",
    "/",
    "",
  ];

  test("agrees with under for every pair of roots", () => {
    for (const a of uris.filter(Boolean)) {
      for (const b of uris.filter(Boolean)) {
        const underAny = createUnderAny(new Set([a, b]));
        for (const uri of uris) {
          assert.strictEqual(underAny(uri), under(uri, a) || under(uri, b), `${uri} in ${a}, ${b}`);
        }
      }
    }
  });

  test("no roots → false", () => {
    assert.strictEqual(createUnderAny(new Set())("file:///src"), false);
  });
});
