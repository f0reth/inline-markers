import { workspace } from "vscode";

import { compileMatcher, globToRegExp, Matcher } from "./comment-scanner";
import { DEFAULT_EXCLUDE, DEFAULT_TAGS } from "./configurations";

// `inline-markers.comments.*`, compiled once into what the decorations and the markers tree
// consume (the configured tags themselves are `matcher.tags`). Kept out of comment-scanner.ts,
// which stays vscode-independent.
export interface CommentScanConfig {
  matcher: Matcher;
  multiline: boolean;
  excludeRes: RegExp[];
  excludeGlobs: string[];
}

export function readCommentScanConfig(): CommentScanConfig {
  const config = workspace.getConfiguration("inline-markers.comments");
  const excludeGlobs = config.get("exclude", DEFAULT_EXCLUDE);
  return {
    matcher: compileMatcher(config.get("tags", DEFAULT_TAGS)),
    multiline: config.get("multilineComments", true),
    excludeRes: excludeGlobs.map(globToRegExp),
    excludeGlobs,
  };
}
