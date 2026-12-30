// Checks the statistics of "Compare groups" (src/stats.ts) against scipy and statsmodels, and the cases that cannot be computed.
//   node --experimental-strip-types --no-warnings scripts/test-stats.mts
// The expected results are in fixtures/stats-reference.json, written by make-stats-reference.py.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Comparison, Method, StatSample, Summary } from "../src/compareTypes.ts";
import { compare, minRankP, summarise } from "../src/stats.ts";

type Case = { name: string; data: number[][]; control: string | null; summaries: Summary[] } & Record<Method, Omit<Comparison, "method">>;
const cases: Case[] = JSON.parse(readFileSync(new URL("./fixtures/stats-reference.json", import.meta.url), "utf8"));
const samples = (...data: number[][]): StatSample[] => data.map((values, i) => ({ key: String(i), label: `Group ${i}`, values }));

// Relative error, so that a p of 1e-30 is also checked; absolute for what is 0 but for rounding.
let worst = 0;
function near(actual: number, expected: number, what: string) {
  const gap = Math.abs(actual - expected), error = gap < 1e-12 && Math.abs(expected) < 1e-12 && !/ p/.test(what) ? 0 : gap / (Math.abs(expected) || 1);
  worst = Math.max(worst, error);
  assert.ok(error < 1e-9, `${what}: ${actual}, expected ${expected}`);
}
/** Every field of ``expected``: numbers with tolerance, the rest equal. */
function matches(actual: unknown, expected: unknown, what: string) {
  if (typeof expected === "number") return near(actual as number, expected, what);
  if (expected === null || typeof expected !== "object") return assert.equal(actual, expected, what);
  assert.ok(actual, what);
  if (Array.isArray(expected)) assert.equal((actual as unknown[]).length, expected.length, what);
  for (const [k, v] of Object.entries(expected)) matches((actual as Record<string, unknown>)[k], v, `${what} ${k}`);
}
/** No NaN nor Infinity anywhere, and p between 0 and 1. */
function sound(c: Comparison): Comparison {
  JSON.stringify(c, (k, v) => { if (typeof v === "number") assert.ok(Number.isFinite(v) && (!/^p/.test(k) || (v >= 0 && v <= 1)), `${k}: ${v}`); return v; });
  for (const x of c.pairs) {
    assert.equal(x.p === null, x.reason !== null);
    assert.equal(x.p === null, x.p_adj === null);
    if (x.p !== null) assert.ok(x.p_adj! >= x.p);
  }
  return c;
}

for (const c of cases) {
  c.data.forEach((values, i) => matches(summarise(values), c.summaries[i], `${c.name}, group ${i}`));
  for (const method of ["welch", "rank"] as const)
    matches(sound(compare(samples(...c.data), { method, control: c.control })), { method, ...c[method] }, `${c.name}, ${method}`);
}

// Example of the design document (referencia.json).
const example = compare(samples([22.1, 23.0, 21.6, 22.7], [26.4, 27.9, 25.8, 27.2], [22.9, 23.8, 22.0, 23.1]), { method: "welch" });
matches(example, { global: { statistic: 30.643741704642622, df1: 2, df2: 5.865198459067297, p: 0.0007852730297017357 }, pairs: [
  { diff: 4.475, statistic: -8.06175454908771, df: 5.287313730466624, p: 0.0003645415604332353, p_adj: 0.001093624681299706 },
  { diff: 0.6, statistic: -1.2377054955105553, df: 5.831060272767266, p: 0.2633333304177464, p_adj: 0.2633333304177464 },
  { diff: -3.875, statistic: 6.56756077840905, df: 5.746451481456331, p: 0.0007112904164703147, p_adj: 0.0014225808329406293 },
] }, "referencia.json");

// Order of the pairs: with a control, it is always a. A control that is not there is no control.
const order = (control?: string | null) => compare(samples([1, 2], [2, 3], [3, 5]), { method: "welch", control }).pairs.map((x) => x.a + x.b);
assert.deepEqual(order(), ["01", "02", "12"]);
assert.deepEqual(order("1"), ["10", "12"]);
assert.deepEqual(order("other"), order(null));

// One replicate: the difference, without p; it counts neither for Holm nor for the global test.
const three = [[20, 21, 22.5], [24, 25, 27], [18, 21, 23]];
for (const method of ["welch", "rank"] as const) {
  const all = sound(compare(samples(...three), { method })), few = sound(compare(samples(...three, [30]), { method }));
  assert.deepEqual(few.global, all.global);
  assert.deepEqual(few.pairs.filter((x) => x.b !== "3"), all.pairs);
  assert.deepEqual(few.pairs.filter((x) => x.b === "3").map((x) => x.reason), Array(3).fill("few-replicates"));
  near(few.pairs[2].diff, method === "welch" ? 30 - 63.5 / 3 : 9, `${method} diff with one value`);
  assert.equal(sound(compare(samples([20, 21], [22, 24], [30]), { method })).global, null, "two comparable samples");
  // Without values there is no difference to give.
  assert.deepEqual(compare(samples(...three, []), { method }), all);
  assert.deepEqual(compare(samples([], ...three), { method, control: "0" }).pairs, []);
  assert.deepEqual(compare([], { method }), { method, global: null, pairs: [] });
}

// No variation, also when it is hidden by floating-point noise: 0.1 + 0.2 is not 0.3.
const noisy = [(20.1 + 20.2 + 20.3) / 3, (20.3 + 20.2 + 20.1) / 3, 20.2, 20.2 + 4e-15];
assert.ok(new Set(noisy).size > 1);
for (const flat of [[20, 20, 20], noisy]) {
  const w = sound(compare(samples(...three, flat), { method: "welch" }));
  assert.deepEqual(w.global, compare(samples(...three), { method: "welch" }).global);
  assert.deepEqual(w.pairs.map((x) => x.reason), [null, null, "no-variation", null, "no-variation", "no-variation"]);
  assert.ok(w.pairs.every((x) => x.reason === null || (x.ci === null && x.statistic === null && x.df === null)));
  assert.equal(summarise(flat).sd, 0);
  assert.equal(compare(samples(flat, [5]), { method: "welch" }).pairs[0].reason, "few-replicates");
  const r = sound(compare(samples(flat, flat, [...flat].reverse()), { method: "rank" }));
  assert.deepEqual([r.global!.statistic, r.global!.p, ...r.pairs.map((x) => x.p)], [0, 1, 1, 1, 1]);
}
const same = sound(compare(samples(Array(30).fill(6), Array(30).fill(6)), { method: "rank" })).pairs[0];
assert.deepEqual([same.diff, same.statistic, same.p], [0, 450, 1], "also with the normal approximation");

assert.deepEqual(summarise([20.5]), { n: 1, mean: 20.5, sd: null, ci: null });
assert.deepEqual(summarise([]), { n: 0, mean: 0, sd: null, ci: null });

// Smallest p of the exact test, reached when the groups do not overlap.
near(minRankP(3, 3), 0.1, "minimum p");
near(minRankP(4, 4), 2 / 70, "minimum p");
assert.equal(minRankP(1, 1), 1);
assert.equal(minRankP(0, 3), 1);
for (const [n1, n2] of [[2, 2], [3, 3], [3, 4], [2, 9], [10, 10]]) {
  const up = (n: number, from: number) => Array.from({ length: n }, (_, i) => from + i);
  near(compare(samples(up(n1, 0), up(n2, 50)), { method: "rank" }).pairs[0].p!, minRankP(n1, n2), `minimum p of ${n1} vs ${n2}`);
}
// Also with ties, where the distribution is not symmetric.
assert.ok(compare(samples([6, 6], [6, 6, 6, 6, 9]), { method: "rank" }).pairs[0].p! >= minRankP(2, 5));

// Instantaneous: 20 groups of 10 are 190 exact tests.
const start = performance.now();
for (const method of ["welch", "rank"] as const) sound(compare(samples(...Array.from({ length: 20 }, (_, g) => Array.from({ length: 10 }, (_, i) => 15 + (g * 7 + i * i * 3) % 101 / 10))), { method }));
const ms = performance.now() - start;
assert.ok(ms < 3000, `${ms} ms`);
console.log(`stats: ok (${cases.length} cases, largest relative error ${worst.toExponential(0)}; 380 pairs in ${ms.toFixed(0)} ms)`);
