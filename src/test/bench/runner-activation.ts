import { runActivationBench } from "./bench-activation";

// 本体を実際に活性化する唯一のベンチ。他のベンチを汚さないよう別ラベル（別ホスト）で実行する。
suite("Activation benchmark", function () {
  this.timeout(60000);

  test("activation", async () => {
    await runActivationBench();
  });
});
