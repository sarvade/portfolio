/*
  Logic for <WatermarkReplay />: replay a high-watermark incremental extract
  against a source table whose rows commit some time after they are stamped.

  The model is the one measured in PostgreSQL 16 for the incremental loads post:
  - A row's updated_at is set when its transaction writes it (now() is the
    transaction start), but other sessions only see the row once it commits.
  - Each extract run reads the committed rows with
    updated_at > watermark - lookback, then sets the watermark to the largest
    updated_at it read (or keeps the old one if it read nothing).
  - A row version that commits after a run, with an updated_at at or below the
    next run's lower bound, is never read: it is lost.

  The source rows are the post's running example. Times are minutes after
  09:00 so the arithmetic stays exact.
*/

export interface Version {
  orderId: number;
  status: string;
  /** updated_at, minutes after 09:00. */
  stamped: number;
  /** When the transaction committed, minutes after 09:00. */
  committed: number;
}

/** Every version written to the source, in write order. Order 102 is written twice. */
export const VERSIONS: readonly Version[] = [
  { orderId: 101, status: 'placed', stamped: 2, committed: 2 },
  { orderId: 102, status: 'placed', stamped: 6, committed: 6 },
  { orderId: 103, status: 'placed', stamped: 4, committed: 11 },
  { orderId: 104, status: 'placed', stamped: 12, committed: 12 },
  { orderId: 105, status: 'placed', stamped: 17, committed: 17 },
  { orderId: 106, status: 'placed', stamped: 11, committed: 22 },
  { orderId: 107, status: 'placed', stamped: 24, committed: 24 },
  { orderId: 102, status: 'shipped', stamped: 26, committed: 26 },
];

/** Extract runs, minutes after 09:00. */
export const RUNS: readonly number[] = [10, 20, 30];

export const LOOKBACKS = [0, 5, 15] as const;
export type Lookback = (typeof LOOKBACKS)[number];

export const WRITES = ['merge', 'append'] as const;
export type Write = (typeof WRITES)[number];

export const LOOKBACK_LABEL: Record<Lookback, string> = {
  0: 'No lookback',
  5: '5 min lookback',
  15: '15 min lookback',
};

export const WRITE_LABEL: Record<Write, string> = {
  merge: 'MERGE on order_id',
  append: 'INSERT (append)',
};

/** "09:04" for 4. */
export function clock(min: number): string {
  const h = 9 + Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Commit delay of a version, in minutes. */
export const delay = (v: Version) => v.committed - v.stamped;

/** The newest committed version of each order at time `t`: what a query at `t` sees. */
export function visibleAt(t: number, versions: readonly Version[] = VERSIONS): number[] {
  const latest = new Map<number, number>();
  versions.forEach((v, i) => {
    if (v.committed > t) return;
    const cur = latest.get(v.orderId);
    if (cur === undefined || versions[cur].committed <= v.committed) latest.set(v.orderId, i);
  });
  return [...latest.values()].sort((a, b) => a - b);
}

export interface Run {
  at: number;
  /** Lower bound of the read: updated_at > lower. null means no lower bound (first run). */
  lower: number | null;
  /** Version indexes read, sorted by updated_at then order_id. */
  read: number[];
  /** Of those, versions an earlier run already read. */
  reread: number[];
  watermarkAfter: number | null;
}

export type Fate = 'loaded' | 'lost' | 'superseded';

export interface Result {
  runs: Run[];
  /** Per version: how many runs read it, and its fate. */
  readCount: number[];
  fate: Fate[];
  /** Versions read, summed over runs. */
  totalReads: number;
  lost: number[];
  /** Rows in the target table and how many order_ids appear more than once. */
  targetRows: number;
  duplicateIds: number;
  /** order_ids in the source at the end with no row in the target. */
  missingIds: number[];
}

export function replay(lookback: Lookback | number, write: Write, versions: readonly Version[] = VERSIONS, runs: readonly number[] = RUNS): Result {
  let wm: number | null = null;
  const readCount = versions.map(() => 0);
  const out: Run[] = [];
  const appended: number[] = [];
  const merged = new Map<number, number>(); // orderId -> version index
  for (const at of runs) {
    const lower = wm === null ? null : wm - lookback;
    const read = visibleAt(at, versions)
      .filter((i) => lower === null || versions[i].stamped > lower)
      .sort((a, b) => versions[a].stamped - versions[b].stamped || versions[a].orderId - versions[b].orderId);
    const reread = read.filter((i) => readCount[i] > 0);
    for (const i of read) {
      readCount[i] += 1;
      appended.push(i);
      const cur = merged.get(versions[i].orderId);
      // MERGE ... WHEN MATCHED AND s.updated_at >= t.updated_at THEN UPDATE
      if (cur === undefined || versions[i].stamped >= versions[cur].stamped) merged.set(versions[i].orderId, i);
    }
    if (read.length) wm = Math.max(...read.map((i) => versions[i].stamped));
    out.push({ at, lower, read, reread, watermarkAfter: wm });
  }
  const finalVisible = new Set(visibleAt(Math.max(...versions.map((v) => v.committed)), versions));
  // A version nobody read is lost if it is still the order's current version at
  // the end; otherwise a newer version replaced it in the source anyway.
  const fate: Fate[] = versions.map((_, i) =>
    readCount[i] > 0 ? 'loaded' : finalVisible.has(i) ? 'lost' : 'superseded',
  );
  const ids = [...new Set(versions.map((v) => v.orderId))];
  const counts = new Map<number, number>();
  for (const i of write === 'append' ? appended : [...merged.values()]) {
    counts.set(versions[i].orderId, (counts.get(versions[i].orderId) ?? 0) + 1);
  }
  return {
    runs: out,
    readCount,
    fate,
    totalReads: out.reduce((s, r) => s + r.read.length, 0),
    lost: fate.flatMap((f, i) => (f === 'lost' ? [i] : [])),
    targetRows: [...counts.values()].reduce((s, n) => s + n, 0),
    duplicateIds: [...counts.values()].filter((n) => n > 1).length,
    missingIds: ids.filter((id) => !counts.has(id)),
  };
}

/** Status of one version in one run, for the table cells. */
export type Cell = 'read' | 'reread' | 'pending' | 'skipped' | 'gone';

export function cell(r: Result, run: number, i: number, versions: readonly Version[] = VERSIONS): Cell {
  const R = r.runs[run];
  if (R.read.includes(i)) return R.reread.includes(i) ? 'reread' : 'read';
  const v = versions[i];
  if (v.committed > R.at) return 'pending';
  if (!visibleAt(R.at, versions).includes(i)) return 'gone';
  return 'skipped';
}

export function whereClause(lower: number | null, lookback: number): string {
  if (lower === null) return 'first run: no lower bound';
  if (lookback === 0) return `updated_at > '${clock(lower)}'`;
  return `updated_at > '${clock(lower + lookback)}' - ${lookback} min`;
}

export interface State {
  lookback: Lookback;
  write: Write;
}

export const DEFAULT_STATE: State = { lookback: 0, write: 'merge' };

export function summary(s: State): string {
  const r = replay(s.lookback, s.write);
  const lostIds = r.lost.map((i) => VERSIONS[i].orderId);
  const lostPart = lostIds.length
    ? `${lostIds.length} of ${new Set(VERSIONS.map((v) => v.orderId)).size} orders never ${lostIds.length === 1 ? 'reaches' : 'reach'} the warehouse (${lostIds.join(' and ')}).`
    : 'Every order reaches the warehouse.';
  const reads = `${r.totalReads} rows read over 3 runs`;
  const target =
    s.write === 'append'
      ? `The append target holds ${r.targetRows} rows, with ${r.duplicateIds} order_id${r.duplicateIds === 1 ? '' : 's'} appearing more than once.`
      : `The merged target holds ${r.targetRows} rows, one per order.`;
  return `${lostPart} ${reads}. ${target}`;
}
