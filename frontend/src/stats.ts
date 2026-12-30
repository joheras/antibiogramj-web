// Statistics of the comparison of zone diameters (pages/ComparePage.tsx). Pure functions without libraries, also run by
// node: scripts/test-stats.mts checks them against scipy and statsmodels.
//  * Every value is a biological replicate (design.ts has already averaged the technical ones).
//  * Welch: it does not assume equal variances. Ranks: Mann-Whitney and Kruskal-Wallis. Pairs are corrected with Holm.
//  * What cannot be computed is null with its reason: never NaN nor Infinity.
import type { Comparison, GlobalTest, Method, PairTest, StatSample, Summary } from "./compareTypes";

/** Exact Mann-Whitney up to this number of ways of sharing out the values (10 vs 10); above, normal approximation. */
const MAX_EXACT = 200_000;
/** In mm. The values are means of numbers with one decimal, and the same mean can differ in its last bits. */
const EPSILON = 1e-9;

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const mean = (xs: number[]) => sum(xs) / xs.length;
const variance = (xs: number[]) => { const m = mean(xs); return sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1); };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
// Not ``variance === 0``: see EPSILON.
const constant = (xs: number[]) => xs.every((x) => Math.abs(x - xs[0]) <= EPSILON);

// ---- Distributions

const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** log Γ(x), x >= 0.5 (all that is needed here). */
function lgamma(x: number): number {
  const t = x + 6.5;
  return 0.5 * Math.log(2 * Math.PI) + (x - 0.5) * Math.log(t) - t + Math.log(LANCZOS.reduce((s, c, i) => s + (i ? c / (x - 1 + i) : c), 0));
}

/** Regularised incomplete beta I_x(a, b) by its continued fraction. ``y`` is 1 - x, given apart not to lose its digits. */
function betainc(a: number, b: number, x: number, y: number): number {
  if (x <= 0) return 0;
  if (y <= 0) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - betainc(b, a, y, x);
  const safe = (v: number) => (Math.abs(v) > 1e-300 ? v : 1e-300);
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(y)) / a;
  let c = 1, d = 1 / safe(1 - (a + b) * x / (a + 1)), h = d;
  for (let m = 1; m < 1000; m++) {
    for (const k of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
      d = 1 / safe(1 + k * d); c = safe(1 + k / c); h *= d * c;
    }
    if (Math.abs(d * c - 1) < 1e-15) break;
  }
  return front * h;
}

/** Regularised upper incomplete gamma Q(s, x): series for small x, continued fraction for the tail. */
function gammaq(s: number, x: number): number {
  if (x <= 0) return 1;
  const front = Math.exp(-x + s * Math.log(x) - lgamma(s));
  if (x < s + 1) {
    let term = 1 / s, total = term;
    for (let k = s + 1; term > total * 1e-16; k++) { term *= x / k; total += term; }
    return 1 - total * front;
  }
  let b = x + 1 - s, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - s);
    b += 2; d = 1 / (an * d + b); c = b + an / c; h *= d * c;
    if (Math.abs(d * c - 1) < 1e-15) break;
  }
  return front * h;
}

/** Two-sided p of Student's t. */
const pT = (t: number, df: number) => betainc(df / 2, 0.5, df / (df + t * t), t * t / (df + t * t));
const pF = (f: number, d1: number, d2: number) => betainc(d2 / 2, d1 / 2, d2 / (d2 + d1 * f), d1 * f / (d2 + d1 * f));
const pChi2 = (x: number, df: number) => gammaq(df / 2, x / 2);
/** Two-sided p of the normal distribution: z² is a chi-squared with one degree of freedom. */
const pZ = (z: number) => pChi2(z * z, 1);

/** The t with 2.5 % of the distribution above it, by bisection until there are no numbers left in between. */
function t975(df: number): number {
  let lo = 0, hi = 2;
  while (pT(hi, df) > 0.05) { lo = hi; hi *= 2; }
  for (;;) {
    const mid = (lo + hi) / 2;
    if (mid <= lo || mid >= hi) return mid;
    if (pT(mid, df) > 0.05) lo = mid; else hi = mid;
  }
}

// ---- Ranks

/** Midranks times two (integers, so that sums are compared exactly) and Σ(t³ - t) over the groups of ties. */
function doubleRanks(values: number[]): { ranks: number[]; ties: number } {
  const order = values.map((_, i) => i).sort((i, j) => values[i] - values[j]);
  const ranks: number[] = new Array(values.length);
  let ties = 0;
  for (let i = 0, j; i < order.length; i = j) {
    for (j = i + 1; j < order.length && values[order[j]] - values[order[i]] <= EPSILON;) j++;
    for (let k = i; k < j; k++) ranks[order[k]] = i + 1 + j;
    ties += (j - i) ** 3 - (j - i);
  }
  return { ranks, ties };
}

function combinations(n: number, k: number): number {
  let c = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) c = c * (n - i + 1) / i;
  return c;
}

/** Smallest two-sided p that the exact Mann-Whitney test can give: 0.1 with 3 vs 3, so never "significant". */
export const minRankP = (n1: number, n2: number): number => (n1 < 1 || n2 < 1 ? 1 : Math.min(1, 2 / combinations(n1 + n2, n1)));

/**
 * U of ``a`` and its two-sided p. The exact one is the permutation distribution of the midranks, so it is also valid
 * with ties. Two-sided: twice the smaller tail, at most 1, as scipy. With ties and unequal n the distribution is not
 * symmetric and other definitions exist; with this one p is never below minRankP.
 */
function mannWhitney(a: number[], b: number[]): { u: number; p: number } {
  const n1 = a.length, n2 = b.length, n = n1 + n2, { ranks, ties } = doubleRanks([...a, ...b]);
  const u = sum(ranks.slice(0, n1)) / 2 - n1 * (n1 + 1) / 2;
  if (combinations(n, n1) > MAX_EXACT) {
    const sd = Math.sqrt(n1 * n2 / 12 * (n + 1 - ties / (n * (n - 1))));
    const z = (Math.abs(u - n1 * n2 / 2) - 0.5) / sd;  // 0.5: continuity
    return { u, p: sd > 0 && z > 0 ? pZ(z) : 1 };
  }
  // ways[k][s]: subsets of k values whose double ranks add up to s. The same as listing them all, but much faster.
  const small = n1 <= n2 ? ranks.slice(0, n1) : ranks.slice(n1), observed = sum(small), size = small.length;
  const ways: Map<number, number>[] = Array.from({ length: size + 1 }, () => new Map());
  ways[0].set(0, 1);
  for (const r of ranks) for (let k = size; k > 0; k--) for (const [s, w] of ways[k - 1]) ways[k].set(s + r, (ways[k].get(s + r) ?? 0) + w);
  let below = 0, above = 0;
  for (const [s, w] of ways[size]) { if (s <= observed) below += w; if (s >= observed) above += w; }
  return { u, p: Math.min(1, 2 * Math.min(below, above) / combinations(n, n1)) };
}

function kruskalWallis(groups: number[][]): GlobalTest {
  const { ranks, ties } = doubleRanks(groups.flat()), n = ranks.length;
  let from = 0, between = 0;
  for (const g of groups) between += (sum(ranks.slice(from, from += g.length)) / 2) ** 2 / g.length;
  const untied = 1 - ties / (n ** 3 - n);
  // All the values equal: nothing to correct, and no difference.
  const h = untied > 0 ? Math.max(0, (12 / (n * (n + 1)) * between - 3 * (n + 1)) / untied) : 0;
  return { test: "kruskal-wallis", statistic: h, df1: groups.length - 1, df2: null, p: pChi2(h, groups.length - 1) };
}

// ---- Welch

function welchT(a: number[], b: number[]) {
  const va = variance(a) / a.length, vb = variance(b) / b.length, se = Math.sqrt(va + vb), diff = mean(b) - mean(a);
  const df = (va + vb) ** 2 / (va * va / (a.length - 1) + vb * vb / (b.length - 1)), t = -diff / se, half = t975(df) * se;
  return { statistic: t, df, p: pT(t, df), ci: [diff - half, diff + half] as [number, number] };
}

function welchAnova(groups: number[][]): GlobalTest {
  const k = groups.length, means = groups.map(mean), w = groups.map((g) => g.length / variance(g)), total = sum(w);
  const centre = sum(w.map((x, i) => x * means[i])) / total;
  const l = sum(w.map((x, i) => (1 - x / total) ** 2 / (groups[i].length - 1)));
  const f = sum(w.map((x, i) => x * (means[i] - centre) ** 2)) / (k - 1) / (1 + 2 * (k - 2) / (k * k - 1) * l), df2 = (k * k - 1) / (3 * l);
  return { test: "welch-anova", statistic: f, df1: k - 1, df2, p: pF(f, k - 1, df2) };
}

// ---- Page

/** Mean, deviation and 95 % confidence interval (Student's t). Without values the mean is 0: look at ``n``. */
export function summarise(values: number[]): Summary {
  const n = values.length;
  if (n < 2) return { n, mean: n ? values[0] : 0, sd: null, ci: null };
  const m = mean(values), sd = constant(values) ? 0 : Math.sqrt(variance(values)), half = sd && t975(n - 1) * sd / Math.sqrt(n);
  return { n, mean: m, sd, ci: [m - half, m + half] };
}

/** Holm's step-down correction, over the pairs that have p. */
function holm(pairs: PairTest[]): void {
  const tested = pairs.filter((x) => x.p !== null).sort((x, y) => x.p! - y.p!);
  let last = 0;
  tested.forEach((x, i) => { x.p_adj = last = Math.max(last, Math.min(1, (tested.length - i) * x.p!)); });
}

/**
 * All the pairs in order or, with ``control`` (the key of a sample), only the control (as ``a``) with each of the others.
 * A sample without values has no difference to show, so it has no pairs.
 */
export function compare(samples: StatSample[], options: { method: Method; control?: string | null }): Comparison {
  const { method } = options, present = samples.filter((s) => s.values.length);
  const control = samples.find((s) => s.key === options.control);
  const couples = control
    ? present.filter((s) => s !== control && control.values.length).map((s) => [control, s])
    : present.flatMap((a, i) => present.slice(i + 1).map((b) => [a, b]));
  const pairs = couples.map(([a, b]): PairTest => {
    const x = a.values, y = b.values;
    const diff = method === "welch" ? mean(y) - mean(x) : median(y.flatMap((v) => x.map((u) => v - u)));
    const pair: PairTest = { a: a.key, b: b.key, diff, ci: null, statistic: null, df: null, p: null, p_adj: null, reason: null };
    if (x.length < 2 || y.length < 2) return { ...pair, reason: "few-replicates" };
    if (method === "rank") { const { u, p } = mannWhitney(x, y); return { ...pair, statistic: u, p }; }
    return constant(x) || constant(y) ? { ...pair, reason: "no-variation" } : { ...pair, ...welchT(x, y) };
  });
  holm(pairs);
  const comparable = samples.map((s) => s.values).filter((v) => v.length > 1 && (method === "rank" || !constant(v)));
  return { method, global: comparable.length < 3 ? null : method === "welch" ? welchAnova(comparable) : kruskalWallis(comparable), pairs };
}
