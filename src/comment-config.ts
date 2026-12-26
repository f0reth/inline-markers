import { window, workspace, WorkspaceConfiguration } from "vscode";

import { compileGlobs, compileMatcher, Matcher } from "./comment-scanner";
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

// The array set for key, or the default: any other value (null, a string) would stop the extension.
function readArray<T>(config: WorkspaceConfiguration, key: string, defaults: T[]): T[] {
  const value = config.get<T[]>(key, defaults);
  if (Array.isArray(value)) return value;
  void window.showWarningMessage(
    `Inline Markers: inline-markers.comments.${key} must be an array. Using the default value.`,
  );
  return defaults;
}

export function readCommentScanConfig(): CommentScanConfig {
  const config = workspace.getConfiguration("inline-markers.comments");
  // an invalid pattern must not stop the extension: report it and go on with the others
  const exclude = compileGlobs(readArray<unknown>(config, "exclude", DEFAULT_EXCLUDE));
  if (exclude.invalid.length > 0) {
    void window.showWarningMessage(
      `Inline Markers: ignored invalid patterns in inline-markers.comments.exclude: ${exclude.invalid.join(", ")}`,
    );
  }
  return {
    matcher: compileMatcher(readArray(config, "tags", DEFAULT_TAGS)),
    multiline: config.get("multilineComments", true),
    excludeRes: exclude.res,
    excludeGlobs: exclude.valid,
  };
}
