# 変更計画書: B1 — 同一行の複数診断インライン表示を 1 件に集約する

## 概要

`updateDiagnosticsOnly`（`src/extension.ts`）は診断 1 件ごとに `lineOptions` を push するため、同一行に複数の診断（Error が 2 件、または Error + Warning など）があると、`showLineDecoratorForDocument`（`src/diagnostic-line.ts`）で同一の行末 range（`[lineEnd, lineEnd]`）を持つ `after` 疑似要素デコレーションが複数生成される。VS Code 上ではこれらが重なって描画され、メッセージが読めなくなる。

本変更では、インライン表示を**行単位で 1 件に集約**する。集約方法はユーザー設定 `inline-markers.diagnosticLine.collapseMode` で切替可能とし、次の 2 モードを提供する。

- `concat`（**デフォルト**）: その行の全診断メッセージを区切り文字 `/` で連結して 1 件にする。色は最重大度に合わせる。
- `highest`: その行で最も重大度の高い診断 1 件のメッセージのみ表示する。

## 変更対象ファイル

| ファイル                         | 変更種別 | 変更内容                                                                                                                                                    |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| src/diagnostic-line.ts           | 変更     | `IDiagnosticLineSettings` に `collapseMode` を追加。行単位集約の純粋関数 `collapseByLine` を追加・export。`showLineDecoratorForDocument` で集約してから描画 |
| src/extension.ts                 | 変更     | `updateSettings` で `collapseMode` を config から読み取り、`diagLine.updateSettings` に渡す                                                                 |
| package.json                     | 変更     | `contributes.configuration` に `inline-markers.diagnosticLine.collapseMode`（enum）を追加                                                                   |
| src/test/diagnostic-line.test.ts | 変更     | `collapseByLine` の回帰テスト追加。既存 `updateSettings({...})` 呼び出しに新フィールドを追加                                                                |

## 実装方針

### 1. `IDiagnosticLineSettings` に `collapseMode` を追加（`src/diagnostic-line.ts`）

```typescript
export type DiagnosticCollapseMode = "concat" | "highest";

export interface IDiagnosticLineSettings {
  showLine: boolean;
  errorLabelBg: string;
  warnLabelBg: string;
  errFontColor: string;
  warnFontColor: string;
  maxLineLength: number;
  collapseMode: DiagnosticCollapseMode; // 追加（required）
}
```

`settings` 初期値にも `collapseMode: "concat"` を設定する。

### 2. 行単位集約の純粋関数 `collapseByLine` を追加・export

テスト容易性のため、集約ロジックは副作用のない純粋関数として切り出して export する（既存の `truncateMessage` をテストでミラーしている方針に対し、本関数は実体を直接テストする）。

```typescript
// 行ごとに最大 1 件へ集約する。Error / Warning のみ対象（描画可能な severity に限定）。
export function collapseByLine(
  opts: ILineOptions[],
  mode: DiagnosticCollapseMode,
): Map<number, { severity: DiagnosticSeverity; message: string }> {
  const byLine = new Map<number, ILineOptions[]>();
  for (const o of opts) {
    if (o.severity !== DiagnosticSeverity.Error && o.severity !== DiagnosticSeverity.Warning) {
      continue; // Info / Hint はインライン非表示（現行挙動を維持）
    }
    const line = o.range.start.line;
    const group = byLine.get(line);
    if (group) group.push(o);
    else byLine.set(line, [o]);
  }

  const result = new Map<number, { severity: DiagnosticSeverity; message: string }>();
  for (const [line, group] of byLine) {
    // DiagnosticSeverity は Error=0 < Warning=1。数値が小さいほど重大。
    const topSeverity = group.reduce(
      (min, o) => (o.severity < min ? o.severity : min),
      group[0].severity,
    );
    const message =
      mode === "highest"
        ? group.find((o) => o.severity === topSeverity)!.message
        : group.map((o) => o.message).join(" / ");
    result.set(line, { severity: topSeverity, message });
  }
  return result;
}
```

- 集約キーは行番号。`opts` の入力順を保持して連結する（severity 順への並べ替えは行わない）。
- `highest` は最重大度の中で最初に出現した診断のメッセージを採用する。
- いずれのモードでも、生成するデコレーションの色／タイプは最重大度（`topSeverity`）に合わせる。

### 3. `showLineDecoratorForDocument` を集約ベースに変更

現状の「診断 1 件ごとにループして push」を、「`collapseByLine` で行単位に集約 → 行ごとに range 解決・切り詰め・push」へ置き換える。`maxLineLength` の切り詰めは**連結後のメッセージ**に対して適用される（現行は連結前の各メッセージに適用されていたが、集約後は連結文字列に対して適用するのが正しい）。

```typescript
const collapsed = collapseByLine(opts, settings.collapseMode);
for (const [line, { severity, message: rawMessage }] of collapsed) {
  if (!categorizedOpts.has(severity)) continue; // 念のためのガード
  if (line < 0 || line >= active.document.lineCount) continue;

  const lineEnd = active.document.lineAt(line).range.end;
  const currentRange = new Range(lineEnd, lineEnd);

  let message = rawMessage;
  if (settings.maxLineLength > 0 && message.length > settings.maxLineLength) {
    message = `${message.substring(0, settings.maxLineLength)}...`;
  }

  categorizedOpts.get(severity)?.push({
    range: currentRange,
    renderOptions: { after: { contentText: ` ${message} ` } },
  });
}
```

### 4. `extension.ts` の設定読み取り

`updateDiagnosticsOnly` の `lineOptions.push` ループ（診断 1 件ごとの push）は**変更しない**。集約は diagnostic-line 側に閉じる。`updateSettings` のみ変更する。

```typescript
diagLine.updateSettings({
  showLine: diagLineEnabled,
  errorLabelBg: config.get("diagnosticLine.errorLabelBg", "#d32f2f88"),
  warnLabelBg: config.get("diagnosticLine.warnLabelBg", "#ff980088"),
  errFontColor: config.get("diagnosticLine.errFontColor", "#efefef"),
  warnFontColor: config.get("diagnosticLine.warnFontColor", "#000000"),
  maxLineLength: config.get("diagnosticLine.maxLineLength", 120),
  collapseMode: config.get("diagnosticLine.collapseMode", "concat"), // 追加
});
```

### 5. `package.json` の設定追加

```jsonc
"inline-markers.diagnosticLine.collapseMode": {
  "type": "string",
  "enum": ["concat", "highest"],
  "default": "concat",
  "description": "How to display multiple diagnostics on the same line. 'concat' joins all messages with ' / '; 'highest' shows only the most severe one."
}
```

## 副作用・注意事項

- **見え方の変化**: 同一行の表示が「全件重なり」から「1 件集約」へ変わる（改善方向）。デフォルト `concat` では行末が長くなりうるが、`maxLineLength` による切り詰めが連結後文字列に適用される。
- **Info / Hint の扱い**: 現行どおりインライン非表示。`concat` でも Info/Hint メッセージは連結対象に含めない（描画用デコレーターが Error/Warning のみのため、挙動の一貫性を優先）。Error/Warning と Info が同じ行に同居する場合、表示は Error/Warning のメッセージのみ。
- **`maxLineLength` 適用範囲の変更**: 連結前の各メッセージ単位ではなく、連結後の 1 文字列に対して切り詰めるようになる。`highest` モードでは実質的に従来と同じ。
- **既存テストの修正が必要**: `IDiagnosticLineSettings.collapseMode` を required で追加するため、`src/test/diagnostic-line.test.ts` 内の既存 `updateSettings({...})` 呼び出し（約 12 箇所）すべてに `collapseMode` フィールドを追加する必要がある（型エラー回避）。
- ガター（`severityMap` 経路）には影響しない。本変更はインライン行表示のみ。

## Git 運用

- ブランチ: `fix/diagnostic-line-collapse`
- コミット分割（コンベンショナルコミット）:
  - `fix(diagnostic-line): collapse multiple diagnostics on a line into one inline message`
    - `src/diagnostic-line.ts`（`collapseByLine` 追加・`showLineDecoratorForDocument` 変更・`collapseMode` 設定追加）
    - `src/extension.ts`（`updateSettings` で `collapseMode` 受け渡し）
    - `package.json`（`collapseMode` 設定追加）
    - `src/test/diagnostic-line.test.ts`（`collapseByLine` の回帰テスト追加・既存呼び出しへのフィールド追加）

設定追加とロジックは密結合のため 1 コミットにまとめる。

---

## 承認のお願い

上記方針（集約場所を diagnostic-line 側にする、`collapseMode` を `concat` デフォルトで設定可能にする、純粋関数 `collapseByLine` を export してテストする）で問題なければ、実装に進みます。
