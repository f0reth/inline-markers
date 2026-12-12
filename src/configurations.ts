import { IDiagnosticLineSettings, TagConfig } from "./types";

// Plain data only: src/test/bench/scanner-runner.ts imports this module in plain Node, so it
// must not depend on vscode.

// Fallbacks for `inline-markers.diagnosticLine.*` — mirrors the package.json defaults.
export const DEFAULT_DIAGNOSTIC_LINE_SETTINGS: IDiagnosticLineSettings = {
  showLine: true,
  errorLabelBg: "#d32f2f88",
  warnLabelBg: "#ff980088",
  errFontColor: "#efefef",
  warnFontColor: "#000000",
  maxLineLength: 120,
  collapseMode: "concat",
};

// Fallback defaults for `inline-markers.comments.tags` — mirrors the package.json default.
// Order defines match priority (earlier wins). Word tags (TODO, FIXME) also appear in the
// sidebar tree; symbol tags (!, ?, *) are decoration-only.
export const DEFAULT_TAGS: TagConfig[] = [
  { tag: "TODO", color: "#FF8C00" },
  { tag: "FIXME", color: "#FFB6C1" },
  { tag: "!", color: "#FF2D00" },
  { tag: "?", color: "#3498DB" },
  { tag: "*", color: "#98C379" },
];

// Fallback for `inline-markers.comments.exclude` — glob patterns where highlighting and
// scanning are disabled.
export const DEFAULT_EXCLUDE: string[] = ["**/*.md", "**/*.mdx"];
