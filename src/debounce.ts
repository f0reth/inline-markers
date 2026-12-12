// Runs fn once, ms after the last schedule() call; schedule() during the wait restarts it.
export function createDebouncer(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel(): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
  }

  function schedule(): void {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      fn();
    }, ms);
  }

  return { schedule, cancel };
}
