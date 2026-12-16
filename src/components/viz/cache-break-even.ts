/*
  Logic for <CacheBreakEven />: run the same Spark actions on a DataFrame with
  and without cache(), and add up the time.

  Every number here is measured, not modeled. They come from the post's
  experiment: PySpark 4.3.0, local[2], 3 GB driver, OpenJDK 21, x86_64,
  10.1 million orders in 8 Parquet files (844 MB). Each setup ran a 6-action
  job 3 times, each time in a fresh Spark application; the numbers are the
  per-action times of the median run (median by 6-action total). The first k
  actions of a run do the same work as a k-action job, because actions run one
  after another, so the total for k actions is the sum of the first k.

  The only arithmetic is addition and subtraction of those measurements.
*/

export const ACTIONS = [
  'Revenue by country',
  'Top 10 customers',
  'Orders per day',
  'Average order by country',
  'Orders over $150',
  'Customers per day',
] as const;

export type Lineage = 'cheap' | 'dedupe';

export const LINEAGES: Record<Lineage, { label: string; code: string }> = {
  cheap: { label: 'Cheap: filter and select', code: 'filter + select' },
  dedupe: { label: 'Expensive: dedupe first', code: 'dropDuplicates + filter + select' },
};

export const MAX_ACTIONS = ACTIONS.length;
export const ACTION_COUNTS = [1, 2, 3, 4, 5, 6] as const;
export type ActionCount = (typeof ACTION_COUNTS)[number];

export interface Inputs {
  lineage: Lineage;
  actions: ActionCount;
}

export const DEFAULT_INPUTS: Inputs = { lineage: 'cheap', actions: 3 };

/**
 * Seconds per action in the median run. Index 0 of `cache` includes building
 * the cache. Copied from the experiment's results file.
 */
export const SECONDS: Record<Lineage, { none: readonly number[]; cache: readonly number[] }> = {
  cheap: { none: [4.01, 7.23, 2.08, 1.65, 0.97, 7.77], cache: [12.98, 6.5, 0.93, 1.29, 0.62, 7.54] },
  dedupe: { none: [22.16, 22.29, 16.35, 17.11, 13.14, 20.88], cache: [43.86, 7.87, 3.51, 3.06, 1.23, 8.55] },
};

/** Running totals, rounded to 0.01 s: TOTALS[l].none[k - 1] is the time for the first k actions. */
const running = (arr: readonly number[]) => {
  let sum = 0;
  return arr.map((v) => (sum = Math.round((sum + v) * 100) / 100));
};

export const TOTALS: Record<Lineage, { none: readonly number[]; cache: readonly number[] }> = {
  cheap: { none: running(SECONDS.cheap.none), cache: running(SECONDS.cheap.cache) },
  dedupe: { none: running(SECONDS.dedupe.none), cache: running(SECONDS.dedupe.cache) },
};

export interface Segment {
  action: string;
  seconds: number;
  /** True for the first cached action, which also builds the cache. */
  builds: boolean;
}

export interface Result {
  lineage: Lineage;
  actions: number;
  none: Segment[];
  cache: Segment[];
  totalNone: number;
  totalCache: number;
  /** totalNone - totalCache. Positive means the cache saved time. */
  saved: number;
  /** Extra time the first action took to build the cache. */
  buildCost: number;
  /** Fewest actions at which the cached total is no larger, or null within 6. */
  breakEven: number | null;
  verdict: 'cache-wins' | 'cache-loses' | 'tie';
  summary: string;
}

const fmt = (s: number) => `${s.toFixed(1)} s`;

export function isLineage(v: string): v is Lineage {
  return v === 'cheap' || v === 'dedupe';
}

export function isActionCount(n: number): n is ActionCount {
  return Number.isInteger(n) && n >= 1 && n <= MAX_ACTIONS;
}

export function breakEven(lineage: Lineage): number | null {
  const t = TOTALS[lineage];
  for (let k = 1; k <= MAX_ACTIONS; k++) {
    if (t.cache[k - 1] <= t.none[k - 1]) return k;
  }
  return null;
}

export function simulate(inputs: Inputs): Result {
  const { lineage, actions } = inputs;
  if (!isLineage(lineage)) throw new Error(`Unknown lineage: ${lineage}`);
  if (!isActionCount(actions)) throw new Error(`Actions must be 1 to ${MAX_ACTIONS}, got ${actions}`);
  const s = SECONDS[lineage];
  const seg = (arr: readonly number[], cached: boolean): Segment[] =>
    arr.slice(0, actions).map((seconds, i) => ({ action: ACTIONS[i], seconds, builds: cached && i === 0 }));
  const totalNone = TOTALS[lineage].none[actions - 1];
  const totalCache = TOTALS[lineage].cache[actions - 1];
  const saved = Math.round((totalNone - totalCache) * 100) / 100;
  const buildCost = Math.round((s.cache[0] - s.none[0]) * 100) / 100;
  const be = breakEven(lineage);
  const verdict = Math.abs(saved) < 0.05 ? 'tie' : saved > 0 ? 'cache-wins' : 'cache-loses';
  const n = `${actions} action${actions === 1 ? '' : 's'}`;
  const pct = Math.round((Math.abs(saved) / totalNone) * 100);
  let summary: string;
  if (verdict === 'cache-wins') {
    summary = `${n}: ${fmt(totalNone)} without cache, ${fmt(totalCache)} with it. The cache saves ${fmt(saved)} (${pct}% less time).`;
  } else if (verdict === 'cache-loses') {
    summary = `${n}: ${fmt(totalNone)} without cache, ${fmt(totalCache)} with it. The cache costs ${fmt(-saved)} more (${pct}% slower).`;
  } else {
    summary = `${n}: ${fmt(totalNone)} without cache, ${fmt(totalCache)} with it. A tie.`;
  }
  return {
    lineage,
    actions,
    none: seg(s.none, false),
    cache: seg(s.cache, true),
    totalNone,
    totalCache,
    saved,
    buildCost,
    breakEven: be,
    verdict,
    summary,
  };
}
