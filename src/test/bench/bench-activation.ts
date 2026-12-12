import * as vscode from "vscode";

// 本体の activate() 内部の所要時間（extension.ts が計測して exports に載せる値）。
// モジュールの読み込み時間は含まない。エディタを開いていない状態で活性化するので、
// activate 末尾の scheduleUpdate(true) はアクティブ文書の解析・描画を行わない。
export async function runActivationBench() {
  const ext = vscode.extensions.getExtension("f0reth.inline-markers")!;
  const result: unknown = await ext.activate();
  const raw: unknown =
    result !== null && typeof result === "object" && "activationDuration" in result
      ? Reflect.get(result, "activationDuration")
      : undefined;
  const duration = typeof raw === "number" ? raw : -1;
  console.log(`[bench] activation duration (no editor open): ${duration.toFixed(3)} ms`);
}
