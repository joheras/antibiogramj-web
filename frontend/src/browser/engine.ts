// The connection with the analysis worker. Its file is large (10 MB): when it cannot be downloaded, the worker never
// answers, so it is made again once and then the user is told; the next request always starts with a new one.
// No imports: scripts/test-engine.mts runs it in Node.

export interface Answer { id?: number; result?: unknown; error?: string; progress?: string; ready?: boolean }
export interface WorkerLike {
  onmessage: ((e: MessageEvent<Answer>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export const LOAD_ERROR = "The analysis engine could not be loaded. Check your connection and try again.";
const SLOW_MS = 3000, RETRY_MS = 1000;

export function engine(create: () => WorkerLike, onProgress: (message: string) => void, fail: (message: string) => Error,
  times = { slow: SLOW_MS, retry: RETRY_MS }) {
  type Request = { message: { id: number; cmd: string; args: unknown }; resolve: (v: unknown) => void; reject: (e: Error) => void };
  const pending = new Map<number, Request>();
  let worker: WorkerLike | null = null;
  let seq = 0;

  const rejectAll = (message: string) => {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) p.reject(new Error(message));
  };

  function start(retry: boolean): WorkerLike {
    const w = create();
    let loaded = false;
    const slow = setTimeout(() => { if (pending.size) onProgress("Downloading the analysis engine (about 10 MB, only the first time)…"); }, times.slow);
    w.onmessage = ({ data }) => {
      loaded = true;
      clearTimeout(slow);
      if (data.ready) return;
      if (data.progress !== undefined) return onProgress(data.progress);
      const p = pending.get(data.id!);
      pending.delete(data.id!);
      if (data.error !== undefined) p?.reject(fail(data.error));
      else p?.resolve(data.result);
    };
    w.onerror = (e) => {
      clearTimeout(slow);
      // An error after loading: the worker goes on, with the images it holds.
      if (loaded) return rejectAll(e.message || "The analysis failed");
      w.terminate();
      if (worker !== w) return;
      worker = null;
      if (!retry) return rejectAll(LOAD_ERROR);
      setTimeout(() => {
        worker = start(false);
        for (const p of pending.values()) worker.postMessage(p.message);
      }, times.retry);
      waiting = true;
    };
    waiting = false;
    return w;
  }
  /** Between the failure and the second attempt: the requests are kept for it. */
  let waiting = false;

  return (cmd: string, args: unknown): Promise<unknown> => new Promise((resolve, reject) => {
    const message = { id: ++seq, cmd, args };
    pending.set(message.id, { message, resolve, reject });
    if (waiting) return;
    worker ??= start(true);
    worker.postMessage(message);
  });
}
