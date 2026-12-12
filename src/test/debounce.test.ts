import * as assert from "node:assert";

import { createDebouncer } from "../debounce";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

suite("createDebouncer", () => {
  test("consecutive schedule() calls collapse into one run after the delay", async () => {
    let runs = 0;
    const d = createDebouncer(() => runs++, 30);
    d.schedule();
    d.schedule();
    d.schedule();
    assert.strictEqual(runs, 0, "does not run synchronously");
    await wait(80);
    assert.strictEqual(runs, 1);
  });

  test("schedule() during the wait restarts the delay", async () => {
    let runs = 0;
    const d = createDebouncer(() => runs++, 60);
    d.schedule();
    await wait(30);
    d.schedule(); // restarts: due at ~90ms, not ~60ms
    await wait(45);
    assert.strictEqual(runs, 0);
    await wait(60);
    assert.strictEqual(runs, 1);
  });

  test("cancel() drops a pending run", async () => {
    let runs = 0;
    const d = createDebouncer(() => runs++, 30);
    d.schedule();
    d.cancel();
    await wait(80);
    assert.strictEqual(runs, 0);
  });

  test("schedule() after a run runs again; cancel() with nothing pending is a no-op", async () => {
    let runs = 0;
    const d = createDebouncer(() => runs++, 20);
    d.cancel();
    d.schedule();
    await wait(60);
    d.schedule();
    await wait(60);
    assert.strictEqual(runs, 2);
  });
});
