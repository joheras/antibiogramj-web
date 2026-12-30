// Results of the comparison of zone diameters: stats.ts computes them, CompareAnalysis.tsx and ZonePlot.tsx show them.

export type Method = "welch" | "rank";

/** ``values``: one per biological replicate. */
export interface StatSample { key: string; label: string; values: number[] }

/** sd and the 95 % confidence interval of the mean are null with fewer than two values. */
export interface Summary { n: number; mean: number; sd: number | null; ci: [number, number] | null }

export interface GlobalTest { test: "welch-anova" | "kruskal-wallis"; statistic: number; df1: number; /** null for Kruskal-Wallis */ df2: number | null; p: number }

/** b compared with a (when there is a control, a is the control). */
export interface PairTest {
  a: string; b: string;
  /** In mm, b minus a: difference of means (Welch) or Hodges-Lehmann estimate (ranks). */
  diff: number;
  /** 95 %, not corrected for multiple comparisons; null for ranks or when it cannot be computed. */
  ci: [number, number] | null;
  /** t (sign of a minus b, as in scipy.stats.ttest_ind(a, b)) or the U of a. */
  statistic: number | null; df: number | null;
  p: number | null;
  /** Holm, over the pairs with p of this comparison. */
  p_adj: number | null;
  /** Why there is no p: a sample with fewer than two replicates, or no variation in one of them (Welch). */
  reason: "few-replicates" | "no-variation" | null;
}

export interface Comparison {
  method: Method;
  /** null with fewer than three comparable samples. */
  global: GlobalTest | null;
  pairs: PairTest[];
}

/** One column of the figure. */
export interface PlotColumn { key: string; label: string; points: { label: string; value: number; no_zone: boolean }[]; mean: number | null; ci: [number, number] | null }
