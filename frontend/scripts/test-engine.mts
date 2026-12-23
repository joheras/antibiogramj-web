// Checks what happens when the analysis worker cannot be loaded (src/browser/engine.ts), with simulated workers.
//   node --experimental-strip-types --no-warnings scripts/test-engine.mts
import assert from "node:assert/strict";
import { engine, LOAD_ERROR, type Answer, type WorkerLike } from "../src/browser/engine.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
class Fake implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null; onerror: WorkerLike["onerror"] = null;
  got: string[] = []; terminated = false;
  constructor(kind: "ok" | "broken" | "slow") {
    if (kind === "broken") setTimeout(() => this.onerror?.({ message: "" } as ErrorEvent), 2);
    if (kind === "ok") setTimeout(() => this.say({ ready: true }), 1);
    this.kind = kind;
  }
  kind: string;
  say(data: Answer) { this.onmessage?.({ data } as MessageEvent<Answer>); }
  postMessage(m: { id: number; cmd: string }) {
    this.got.push(m.cmd);
    if (this.kind === "ok" && m.cmd !== "hang") setTimeout(() => this.say(m.cmd === "bad" ? { id: m.id, error: "bad image" } : { id: m.id, result: m.cmd }), 3);
  }
  terminate() { this.terminated = true; }
}
function setup(...kinds: ("ok" | "broken" | "slow")[]) {
  const made: Fake[] = [], progress: string[] = [];
  const call = engine(() => { const w = new Fake(kinds[made.length] ?? "ok"); made.push(w); return w; }, (m) => progress.push(m),
    (m) => new Error(`422 ${m}`), { slow: 15, retry: 20 });
  return { call, made, progress };
}

// Normal use: one worker for everything, and an error of the analysis does not replace it.
let t = setup("ok");
assert.equal(await t.call("open", {}), "open");
await assert.rejects(t.call("bad", {}), /422 bad image/);
assert.equal(await t.call("disks", {}), "disks");
assert.equal(t.made.length, 1);

// A passing failure: repeated alone, with every request in order, also the one made while waiting.
t = setup("broken", "ok");
const first = t.call("open", {}), second = t.call("disks", {});
await wait(8);
const third = t.call("halos", {});
assert.deepEqual(await Promise.all([first, second, third]), ["open", "disks", "halos"]);
assert.deepEqual([t.made.length, t.made[0].terminated, t.made[1].got.join()], [2, true, "open,disks,halos"]);

// It fails twice: the user is told, and trying again later works (it used to wait forever).
t = setup("broken", "broken", "ok");
await assert.rejects(t.call("open", {}), { message: LOAD_ERROR });
assert.equal(await t.call("open", {}), "open");
assert.equal(t.made.length, 3);

// A slow download is explained, not cut.
t = setup("slow");
void t.call("open", {});
await wait(25);
assert.match(t.progress.join(), /Downloading the analysis engine/);
assert.equal(t.made[0].terminated, false);

// An error after loading: the requests are answered and the worker, which holds the images, goes on.
t = setup("ok");
await t.call("open", {});
const hung = t.call("hang", {});
t.made[0].onerror!({ message: "out of memory" } as ErrorEvent);
await assert.rejects(hung, /out of memory/);
assert.equal(await t.call("disks", {}), "disks");
assert.equal(t.made.length, 1);
console.log("engine: ok");
