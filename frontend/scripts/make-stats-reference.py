"""Writes fixtures/stats-reference.json, the expected results of scripts/test-stats.mts, with scipy and statsmodels:
     python3 scripts/make-stats-reference.py      (numpy, scipy >= 1.11, statsmodels; a few seconds)
Mann-Whitney is exact up to 200000 combinations: the permutation distribution of the rank sum (with midranks), two-sided
as twice the smaller tail and at most 1 (scipy.stats.permutation_test). Above that, scipy's asymptotic method."""
import json, math, pathlib
from itertools import combinations
import numpy as np
from scipy import stats
from statsmodels.stats.multitest import multipletests
from statsmodels.stats.oneway import anova_oneway

rng = np.random.default_rng(20261230)
def normal(*groups):  # (n, mean, sd) of each group, with one decimal like the diameters
    return [[round(float(x), 1) for x in rng.normal(m, s, n)] for n, m, s in groups]
def technical(*groups):  # means of three disks: equal values may differ in their last bits
    return [[sum(round(float(x), 1) for x in rng.normal(m, s, 3)) / 3 for _ in range(n)] for n, m, s in groups]

example = json.loads('{"WT": [22.1, 23.0, 21.6, 22.7], "mutant": [26.4, 27.9, 25.8, 27.2], "complemented": [22.9, 23.8, 22.0, 23.1]}')
cases = [
    ('example of the design document', list(example.values()), None),
    ('two groups of 3', normal((3, 20, 1), (3, 23, 1)), None),
    ('two groups of 2', [[20.1, 21.3], [24.0, 24.2]], None),
    ('unequal n and variances', normal((3, 20, .5), (9, 22, 4)), None),
    ('three groups', normal((3, 18, 1), (4, 18, 1), (5, 21, 1)), None),
    ('four groups, variances 0.3 to 5', normal((4, 25, .3), (4, 25, 1), (6, 26, 2), (5, 28, 5)), None),
    ('five groups with control', normal((4, 20, 1), (4, 20, 1), (3, 24, 1), (5, 15, 2), (4, 21, 1)), 2),
    ('six groups', normal(*[(int(n), 20 + i / 2, 1 + i / 3) for i, n in enumerate((3, 5, 4, 7, 2, 6))]), None),
    ('ties, unequal n', [[6, 6, 6, 9], [6, 6, 12, 14, 14, 15, 9], [18, 14, 14]], None),
    ('ties, skewed', [[20, 21], [20, 20, 20, 20, 22, 21]], None),
    ('no zone in most', [[6, 6, 6, 6, 6.5], [6, 6, 6, 6, 6, 6, 8], [6, 6, 12, 13]], 0),
    ('means of three disks', technical((4, 20, .1), (5, 20, .1), (4, 20.1, .1)), None),
    ('extreme p', normal((12, 6.5, .2), (12, 40, .3), (10, 25, .2)), None),
    ('extreme p, exact ranks', normal((9, 10, .5), (10, 30, .5)), None),
    ('no difference, large', normal((30, 20, 1), (45, 20, 1), (25, 20.1, 3)), None),
    ('large with ties', [[round(x) for x in g] for g in normal((40, 20, 2), (15, 21, 2), (12, 23, 1))], None),
    ('same means', [[19, 20, 21], [18, 20, 22], [17, 20, 23]], None),
]
EXACT = 200_000

def summary(x):
    ci = stats.t.interval(.95, len(x) - 1, loc=np.mean(x), scale=stats.sem(x))
    return {'n': len(x), 'mean': float(np.mean(x)), 'sd': float(np.std(x, ddof=1)), 'ci': [float(v) for v in ci]}

def welch(a, b):
    r = stats.ttest_ind(a, b, equal_var=False); lo, hi = r.confidence_interval(.95)  # of mean(a) - mean(b)
    return {'diff': float(np.mean(b) - np.mean(a)), 'ci': [-float(hi), -float(lo)], 'statistic': float(r.statistic), 'df': float(r.df), 'p': float(r.pvalue)}

def ranks(a, b):
    diff = float(np.median(np.subtract.outer(b, a)))
    a, b = np.round(a, 9), np.round(b, 9)  # ties hidden by floating-point noise
    n1, both = len(a), np.concatenate([a, b]); r = stats.rankdata(both)
    if math.comb(len(both), n1) <= EXACT:
        p = stats.permutation_test((r[:n1], r[n1:]), lambda x, y, axis: x.sum(axis=axis), vectorized=True, n_resamples=np.inf, batch=20000).pvalue
        if len(set(both)) == len(both): assert abs(p - stats.mannwhitneyu(a, b, method='exact').pvalue) < 1e-12
    else: p = stats.mannwhitneyu(a, b, method='asymptotic', use_continuity=True).pvalue
    return {'diff': diff, 'ci': None, 'statistic': float(stats.mannwhitneyu(a, b).statistic), 'df': None, 'p': float(p)}

def comparison(groups, control, test, overall):
    index = list(combinations(range(len(groups)), 2)) if control is None else [(control, j) for j in range(len(groups)) if j != control]
    pairs = [{'a': str(i), 'b': str(j), **test(groups[i], groups[j])} for i, j in index]
    for x, q in zip(pairs, multipletests([x['p'] for x in pairs], method='holm')[1]): x['p_adj'] = float(q)
    return {'global': overall(groups) if len(groups) > 2 else None, 'pairs': pairs}

def welch_anova(groups):
    r = anova_oneway(groups, use_var='unequal', welch_correction=True)
    return {'test': 'welch-anova', 'statistic': float(r.statistic), 'df1': float(r.df_num), 'df2': float(r.df_denom), 'p': float(r.pvalue)}

def kruskal(groups):
    r = stats.kruskal(*[np.round(g, 9) for g in groups])
    return {'test': 'kruskal-wallis', 'statistic': float(r.statistic), 'df1': len(groups) - 1, 'df2': None, 'p': float(r.pvalue)}

out = [{'name': name, 'data': groups, 'control': None if control is None else str(control), 'summaries': [summary(g) for g in groups],
        'welch': comparison(groups, control, welch, welch_anova), 'rank': comparison(groups, control, ranks, kruskal)} for name, groups, control in cases]
path = pathlib.Path(__file__).parent / 'fixtures' / 'stats-reference.json'
path.write_text('[\n' + ',\n'.join(json.dumps(c, allow_nan=False) for c in out) + '\n]\n')
print(f'{path.name}: {len(out)} cases, p from {min(x["p"] for c in out for x in c["welch"]["pairs"]):.0e}')
