import * as v8 from "node:v8";
import * as vm from "node:vm";

// The Extension Host is not started with --expose-gc; a context created after setting the flag has
// the gc function.
v8.setFlagsFromString("--expose-gc");
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const gc = vm.runInNewContext("gc") as () => void;

async function usedHeap(): Promise<number> {
  for (let i = 0; i < 3; i++) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return process.memoryUsage().heapUsed;
}

// How many bytes the heap grows by while the result of create is alive. Other code in the host adds
// noise of about 1 MB, so what is looked for should be well above that.
export async function retainedBytes(create: () => unknown): Promise<number> {
  const before = await usedHeap();
  const kept = [await create()];
  const bytes = (await usedHeap()) - before;
  kept.pop(); // keeps the result reachable until here
  return bytes;
}
