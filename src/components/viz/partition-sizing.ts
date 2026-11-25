/*
  How many partitions does Spark use? Two rules, ported from Spark v4.3.0:

  1. Reading files (FilePartition.maxSplitBytes, PartitionedFileUtil.splitFiles and
     FilePartition.getFilePartitions): pick a split size, cut files into splits,
     sort the splits by size (largest first) and pack them into partitions,
     charging every split an "open cost".
  2. After a shuffle, with AQE on (CoalesceShufflePartitions and
     ShufflePartitionsUtil.coalescePartitionsAndGetSpecs): pick a target size and
     merge neighbouring shuffle partitions up to it.

  Used by PartitionPlanner.astro, in the browser and in the server render.
*/

export const MiB = 1024 * 1024;

// ---------------------------------------------------------------------------
// 1. Reading files
// ---------------------------------------------------------------------------

export interface ReadSettings {
  /** spark.sql.files.maxPartitionBytes, default 128 MB */
  maxPartitionBytes: number;
  /** spark.sql.files.openCostInBytes, default 4 MB */
  openCostInBytes: number;
  /** spark.sql.files.minPartitionNum, else the default parallelism (total cores) */
  minPartitionNum: number;
}

export const DEFAULT_READ: Omit<ReadSettings, 'minPartitionNum'> = {
  maxPartitionBytes: 128 * MiB,
  openCostInBytes: 4 * MiB,
};

export interface SplitSize {
  totalBytes: number;
  bytesPerCore: number;
  maxSplitBytes: number;
  /** Which of the three terms won. */
  limitedBy: 'maxPartitionBytes' | 'bytesPerCore' | 'openCost';
}

/** FilePartition.maxSplitBytes: min(maxPartitionBytes, max(openCost, bytesPerCore)). */
export function maxSplitBytes(fileSizes: readonly number[], s: ReadSettings): SplitSize {
  // Every file is counted with its open cost added (the Seq[PartitionDirectory] overload).
  const totalBytes = fileSizes.reduce((sum, len) => sum + len + s.openCostInBytes, 0);
  const bytesPerCore = Math.floor(totalBytes / s.minPartitionNum);
  const maxSplit = Math.min(s.maxPartitionBytes, Math.max(s.openCostInBytes, bytesPerCore));
  const limitedBy =
    maxSplit === s.maxPartitionBytes ? 'maxPartitionBytes' : maxSplit === bytesPerCore ? 'bytesPerCore' : 'openCost';
  return { totalBytes, bytesPerCore, maxSplitBytes: maxSplit, limitedBy };
}

/** PartitionedFileUtil.splitFiles for a splittable file: cut it every maxSplitBytes. */
export function splitFile(len: number, maxSplit: number): number[] {
  const out: number[] = [];
  for (let offset = 0; offset < len; offset += maxSplit) {
    out.push(Math.min(maxSplit, len - offset));
  }
  return out;
}

/**
 * FilePartition.getFilePartitions ("next fit decreasing"): returns the bytes of
 * file data in each read partition, not counting open costs.
 */
export function packSplits(splits: readonly number[], maxSplit: number, openCost: number): number[] {
  const sorted = [...splits].sort((a, b) => b - a);
  const partitions: number[] = [];
  let current = 0; // bytes charged to the open partition, open costs included
  let data = 0; // file bytes in the open partition
  let files = 0;
  const close = () => {
    if (files > 0) partitions.push(data);
    current = 0;
    data = 0;
    files = 0;
  };
  for (const len of sorted) {
    if (current + len > maxSplit) close();
    current += len + openCost;
    data += len;
    files += 1;
  }
  close();
  return partitions;
}

export interface ReadPlan extends SplitSize {
  splits: number;
  partitions: number[];
}

export function planRead(fileSizes: readonly number[], s: ReadSettings): ReadPlan {
  const size = maxSplitBytes(fileSizes, s);
  const splits = fileSizes.flatMap((len) => splitFile(len, size.maxSplitBytes));
  return { ...size, splits: splits.length, partitions: packSplits(splits, size.maxSplitBytes, s.openCostInBytes) };
}

// ---------------------------------------------------------------------------
// 2. Coalescing shuffle partitions (AQE)
// ---------------------------------------------------------------------------

export interface CoalesceSettings {
  /** spark.sql.adaptive.advisoryPartitionSizeInBytes, default 64 MB */
  advisoryPartitionSize: number;
  /** spark.sql.adaptive.coalescePartitions.minPartitionSize, default 1 MB */
  minPartitionSize: number;
  /** spark.sql.adaptive.coalescePartitions.parallelismFirst, default true */
  parallelismFirst: boolean;
  /** sparkContext.defaultParallelism */
  defaultParallelism: number;
  /** spark.sql.adaptive.coalescePartitions.maxReducerPartitionsPerTask (new in 4.3.0), default unbounded */
  maxReducerPartitionsPerTask?: number;
}

export const DEFAULT_COALESCE: Omit<CoalesceSettings, 'defaultParallelism'> = {
  advisoryPartitionSize: 64 * MiB,
  minPartitionSize: 1 * MiB,
  parallelismFirst: true,
};

/** [start, end) reducer indices of one coalesced task. */
export type Spec = [number, number];

/** ShufflePartitionsUtil.coalescePartitionsAndGetSpecs. bytes[j][i] is shuffle j's partition i. */
export function coalesceSpecs(
  bytes: readonly (readonly number[])[],
  targetSize: number,
  minPartitionSize: number,
  maxReducer = Number.MAX_SAFE_INTEGER,
): Spec[] {
  const end = bytes[0].length;
  const specs: Spec[] = [];
  let coalescedSize = 0;
  let i = 0;
  let latestSplitPoint = 0;
  let latestPartitionSize = 0;
  const create = (force = false) => {
    if (coalescedSize > 0 || force) specs.push([latestSplitPoint, i]);
  };
  const within = (a: number, b: number) => b - a <= maxReducer;

  while (i < end) {
    let cur = 0;
    for (const shuffle of bytes) cur += shuffle[i];
    if (i > latestSplitPoint && i - latestSplitPoint >= maxReducer) {
      create();
      latestSplitPoint = i;
      latestPartitionSize = coalescedSize;
      coalescedSize = cur;
    } else if (i > latestSplitPoint && coalescedSize + cur > targetSize) {
      if (coalescedSize < minPartitionSize) {
        if (latestPartitionSize > 0 && latestPartitionSize < cur && within(specs[specs.length - 1][0], i)) {
          specs[specs.length - 1] = [specs[specs.length - 1][0], i];
          latestSplitPoint = i;
          latestPartitionSize += coalescedSize;
          coalescedSize = cur;
        } else {
          coalescedSize += cur;
        }
      } else {
        create();
        latestSplitPoint = i;
        latestPartitionSize = coalescedSize;
        coalescedSize = cur;
      }
    } else {
      coalescedSize += cur;
    }
    i += 1;
  }
  if (coalescedSize < minPartitionSize && latestPartitionSize > 0 && within(specs[specs.length - 1][0], end)) {
    specs[specs.length - 1] = [specs[specs.length - 1][0], end];
  } else {
    create(specs.length === 0);
  }
  return specs;
}

export interface CoalescePlan {
  totalBytes: number;
  /** ceil(total / minNumPartitions): the "keep every core busy" size */
  maxTargetSize: number;
  targetSize: number;
  limitedBy: 'advisory' | 'parallelism' | 'total' | 'minPartitionSize';
  /** null when Spark keeps the original partitions (nothing to merge). */
  specs: Spec[] | null;
  tasks: number;
  taskBytes: number[];
}

/** ShufflePartitionsUtil.coalescePartitions for shuffles with no skew handling. */
export function planCoalesce(bytes: readonly (readonly number[])[], s: CoalesceSettings): CoalescePlan {
  const minNumPartitions = Math.max(s.parallelismFirst ? s.defaultParallelism : 1, 1);
  const totalBytes = bytes.reduce((sum, shuffle) => sum + shuffle.reduce((a, b) => a + b, 0), 0);
  const maxTargetSize = Math.ceil(totalBytes / minNumPartitions);
  const targetSize = Math.max(Math.min(maxTargetSize, s.advisoryPartitionSize), s.minPartitionSize);
  const limitedBy =
    targetSize === s.minPartitionSize && s.minPartitionSize > Math.min(maxTargetSize, s.advisoryPartitionSize)
      ? 'minPartitionSize'
      : maxTargetSize < s.advisoryPartitionSize
        ? s.parallelismFirst
          ? 'parallelism'
          : 'total'
        : 'advisory';
  const n = bytes[0].length;
  const raw = coalesceSpecs(bytes, targetSize, s.minPartitionSize, s.maxReducerPartitionsPerTask);
  const specs = raw.length < n ? raw : null;
  const used: Spec[] = specs ?? Array.from({ length: n }, (_, k) => [k, k + 1] as Spec);
  const taskBytes = used.map(([a, b]) => {
    let sum = 0;
    for (const shuffle of bytes) for (let k = a; k < b; k++) sum += shuffle[k];
    return sum;
  });
  return { totalBytes, maxTargetSize, targetSize, limitedBy, specs, tasks: used.length, taskBytes };
}

/** Spread `total` bytes as evenly as possible over `n` shuffle partitions (no skew). */
export function evenSizes(total: number, n: number): number[] {
  const base = Math.floor(total / n);
  const extra = total - base * n;
  return Array.from({ length: n }, (_, k) => base + (k < extra ? 1 : 0));
}

// ---------------------------------------------------------------------------
// The widget's scenarios
// ---------------------------------------------------------------------------

export const GB = 1024 * MiB;

/** The orders table from the post: 8 Parquet files, measured sizes in bytes. */
export const ORDERS_FILES = [
  196727576, 196742256, 196811897, 196775553, 196915650, 196797791, 196921363, 196829840,
];
/** The post's 1,000 tiny files averaged 3,307 bytes. */
export const TINY_FILE_BYTES = 3307;
/** Shuffle bytes written by GROUP BY customer_id in the experiment. */
export const ORDERS_SHUFFLE_BYTES = 217750640;

export const READ_TABLES = [
  { key: 'orders', label: 'orders: 8 files, 1.5 GB', files: () => ORDERS_FILES },
  { key: 'tiny', label: '1,000 tiny files, 3 MB', files: () => Array(1000).fill(TINY_FILE_BYTES) },
  { key: 'lake', label: '400 files, 50 GB', files: () => Array(400).fill(128 * MiB) },
] as const;

export const CORE_OPTIONS = [4, 16, 64, 256] as const;
export const MAX_PARTITION_OPTIONS = [64, 128, 256] as const;
export const SHUFFLE_OPTIONS = [
  { key: 'small', label: '20 MB', bytes: 20 * MiB },
  { key: 'orders', label: '208 MB (the post)', bytes: ORDERS_SHUFFLE_BYTES },
  { key: 'big', label: '50 GB', bytes: 50 * GB },
] as const;
export const SHUFFLE_PARTITION_OPTIONS = [200, 2000] as const;
export const AQE_OPTIONS = [
  { key: 'off', label: 'AQE off' },
  { key: 'default', label: 'AQE on (default)' },
  { key: 'size', label: 'AQE on, parallelismFirst=false' },
] as const;

export type ReadKey = (typeof READ_TABLES)[number]['key'];
export type ShuffleKey = (typeof SHUFFLE_OPTIONS)[number]['key'];
export type AqeKey = (typeof AQE_OPTIONS)[number]['key'];

export interface ReadInputs {
  table: ReadKey;
  cores: number;
  maxPartitionMb: number;
}

export interface ShuffleInputs {
  shuffle: ShuffleKey;
  cores: number;
  shufflePartitions: number;
  aqe: AqeKey;
}

export const DEFAULT_READ_INPUTS: ReadInputs = { table: 'orders', cores: 4, maxPartitionMb: 128 };
export const DEFAULT_SHUFFLE_INPUTS: ShuffleInputs = { shuffle: 'orders', cores: 4, shufflePartitions: 200, aqe: 'default' };

/** Format bytes the way the post does: MB means MiB, like Spark's config strings. */
export function fmt(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB`;
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(bytes >= 10 * MiB ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

const waves = (tasks: number, cores: number) => Math.ceil(tasks / cores);

export interface ReadResult {
  plan: ReadPlan;
  files: number;
  waves: number;
  formula: string;
  summary: string;
}

export function readScenario(inp: ReadInputs): ReadResult {
  const table = READ_TABLES.find((t) => t.key === inp.table) ?? READ_TABLES[0];
  const files = table.files();
  const plan = planRead(files, {
    maxPartitionBytes: inp.maxPartitionMb * MiB,
    openCostInBytes: DEFAULT_READ.openCostInBytes,
    minPartitionNum: inp.cores,
  });
  const n = plan.partitions.length;
  const w = waves(n, inp.cores);
  const formula =
    `split = min(${inp.maxPartitionMb} MB, max(4 MB, ${fmt(plan.totalBytes)} / ${inp.cores} cores = ${fmt(plan.bytesPerCore)})) = ${fmt(plan.maxSplitBytes)}`;
  const why =
    plan.limitedBy === 'maxPartitionBytes'
      ? `maxPartitionBytes won, so splits are ${inp.maxPartitionMb} MB.`
      : plan.limitedBy === 'bytesPerCore'
        ? `The table is small for ${inp.cores} cores, so Spark shrinks the split to ${fmt(plan.maxSplitBytes)} to give every core work.`
        : `The open cost (4 MB) is the floor on the split size.`;
  const summary = `${files.length.toLocaleString('en-US')} files become ${n.toLocaleString('en-US')} read task${n === 1 ? '' : 's'} (${w} wave${w === 1 ? '' : 's'} on ${inp.cores} cores). ${why}`;
  return { plan, files: files.length, waves: w, formula, summary };
}

export interface ShuffleResult {
  plan: CoalescePlan | null;
  tasks: number;
  taskBytes: number[];
  waves: number;
  formula: string;
  summary: string;
}

export function shuffleScenario(inp: ShuffleInputs): ShuffleResult {
  const opt = SHUFFLE_OPTIONS.find((o) => o.key === inp.shuffle) ?? SHUFFLE_OPTIONS[1];
  const sizes = evenSizes(opt.bytes, inp.shufflePartitions);
  if (inp.aqe === 'off') {
    const w = waves(inp.shufflePartitions, inp.cores);
    return {
      plan: null,
      tasks: inp.shufflePartitions,
      taskBytes: sizes,
      waves: w,
      formula: `tasks = spark.sql.shuffle.partitions = ${inp.shufflePartitions}`,
      summary: `${inp.shufflePartitions} tasks of about ${fmt(sizes[0])} each, whatever the data size (${w} wave${w === 1 ? '' : 's'} on ${inp.cores} cores). If this stage writes a table, that's up to ${inp.shufflePartitions} files.`,
    };
  }
  const plan = planCoalesce([sizes], {
    ...DEFAULT_COALESCE,
    parallelismFirst: inp.aqe === 'default',
    defaultParallelism: inp.cores,
  });
  const w = waves(plan.tasks, inp.cores);
  const largest = Math.max(...plan.taskBytes);
  const formula =
    inp.aqe === 'default'
      ? `target = max(1 MB, min(64 MB, ${fmt(plan.totalBytes)} / ${inp.cores} cores = ${fmt(plan.maxTargetSize)})) = ${fmt(plan.targetSize)}`
      : `target = max(1 MB, min(64 MB, ${fmt(plan.totalBytes)})) = ${fmt(plan.targetSize)}`;
  if (plan.specs === null) {
    return {
      plan,
      tasks: plan.tasks,
      taskBytes: plan.taskBytes,
      waves: w,
      formula,
      summary: `Nothing to merge: every one of the ${inp.shufflePartitions} partitions (about ${fmt(largest)}) is already at or over the ${fmt(plan.targetSize)} target, so AQE keeps all ${inp.shufflePartitions} tasks (${w} waves on ${inp.cores} cores). AQE only merges. To get smaller tasks, raise spark.sql.shuffle.partitions.`,
    };
  }
  const why =
    plan.limitedBy === 'parallelism'
      ? `The target came from "keep ${inp.cores} cores busy", not from 64 MB.`
      : plan.limitedBy === 'total'
        ? 'The whole shuffle is under 64 MB, so it fits in one task.'
        : plan.limitedBy === 'minPartitionSize'
          ? 'The 1 MB floor set the target.'
          : 'The 64 MB advisory size set the target.';
  const summary = `${inp.shufflePartitions} shuffle partitions are merged into ${plan.tasks} task${plan.tasks === 1 ? '' : 's'}, the largest about ${fmt(largest)} (${w} wave${w === 1 ? '' : 's'} on ${inp.cores} cores). ${why}`;
  return { plan, tasks: plan.tasks, taskBytes: plan.taskBytes, waves: w, formula, summary };
}
