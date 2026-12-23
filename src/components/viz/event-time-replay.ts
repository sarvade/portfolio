/*
  Logic for <EventTimeReplay />: a windowed count in Spark Structured
  Streaming with a watermark, replayed one micro-batch at a time.

  The rules are ported from Spark 4.3.0:
  - WatermarkTracker.updateWatermark: after a batch, the watermark becomes
    max(event time seen) - delay, and it never moves backwards. Rows that are
    later dropped still count toward the max.
  - StateStoreSaveExec + WatermarkSupport.watermarkExpression: for a window
    aggregation, a row is late when its window END is <= the watermark in
    effect for the batch. The test is on the window, not on the row's own
    event time.
  - numRowsDroppedByWatermark counts dropped rows at the state store, which
    for an aggregation are merged aggregates (one per grouping key), not
    raw events.
  - shouldRunAnotherBatch: when the watermark moves, Spark runs a batch with
    no data. In append mode that batch emits and evicts the windows whose end
    is <= the new watermark. In update mode it only evicts.

  Every scenario, delay and output mode here (16 runs) was run through real
  PySpark 4.3.0, and the model reproduces the watermark, the drop metric, the
  rows written to the sink and the state size of every micro-batch.

  Times are minutes after 12:00 on one day, so 31 means 12:31 and 90 means 13:30.
*/

export type Scenario = 'normal' | 'badclock';
export type Mode = 'append' | 'update';
export type Delay = 0 | 5 | 10 | 15;

export const WINDOW_MINUTES = 10;
export const DELAYS: readonly Delay[] = [0, 5, 10, 15];
export const MODES: readonly Mode[] = ['append', 'update'];

export const SCENARIOS: Record<Scenario, { label: string; note: string; batches: number[][] }> = {
  normal: {
    label: 'Normal stream',
    note: 'Orders arrive a little out of order, plus 2 that are very late.',
    batches: [
      [1, 3, 7],
      [12, 14, 8],
      [22, 9],
      [5, 6, 11, 25],
      [31],
    ],
  },
  badclock: {
    label: 'One bad clock',
    note: 'One device stamps an order 13:30 instead of 12:10.',
    batches: [
      [1, 3, 7],
      [90, 8],
      [9, 12, 14],
      [31],
    ],
  },
};

export const DEFAULT_INPUTS = { scenario: 'normal' as Scenario, delay: 10 as Delay, mode: 'append' as Mode };

export interface Inputs {
  scenario: Scenario;
  delay: Delay;
  mode: Mode;
}

export interface EventResult {
  minute: number;
  label: string;
  window: number; // window start, minutes after 12:00
  counted: boolean;
  /** Counted even though its own event time is before the watermark. */
  olderThanWatermark: boolean;
}

export interface WindowCount {
  window: number;
  count: number;
}

export interface BatchResult {
  index: number; // 1-based
  /** Watermark in effect while this batch runs. null = not set yet (Spark reports 1970-01-01). */
  watermarkIn: number | null;
  events: EventResult[];
  /** Window keys dropped at the state store, what numRowsDroppedByWatermark reports. */
  droppedKeys: number;
  /** Rows the sink receives in the data batch itself. */
  emittedInBatch: WindowCount[];
  maxSeen: number;
  /** Watermark after the batch. */
  watermarkOut: number | null;
  /** Windows closed (evicted from state) because the watermark moved after this batch. */
  closedAfter: WindowCount[];
  /** Rows the sink receives in the no-data batch that follows (append mode only). */
  emittedAfter: WindowCount[];
  /** Windows held in state at the end of this step. */
  stateRows: number;
}

export interface ReplayResult {
  inputs: Inputs;
  batches: BatchResult[];
  windows: number[];
  /** Last value the sink holds per window (append: final rows, update: latest update). */
  sinkCounts: Map<number, number>;
  /** What a batch recount over every event would say. */
  trueCounts: Map<number, number>;
  lost: EventResult[];
  /** Windows still open in state at the end (append mode has not emitted them). */
  openAtEnd: number[];
  summary: string;
}

export const isScenario = (v: unknown): v is Scenario => v === 'normal' || v === 'badclock';
export const isMode = (v: unknown): v is Mode => v === 'append' || v === 'update';
export const isDelay = (v: unknown): v is Delay => (DELAYS as readonly unknown[]).includes(v);

export function clock(minute: number): string {
  const h = 12 + Math.floor(minute / 60);
  const m = ((minute % 60) + 60) % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

export const windowOf = (minute: number) => Math.floor(minute / WINDOW_MINUTES) * WINDOW_MINUTES;
export const windowLabel = (start: number) => `${clock(start)}-${clock(start + WINDOW_MINUTES)}`;

export function replay(inputs: Inputs): ReplayResult {
  const { scenario, delay, mode } = inputs;
  const batches = SCENARIOS[scenario].batches;
  const state = new Map<number, number>();
  const sink = new Map<number, number>();
  const trueCounts = new Map<number, number>();
  const lost: EventResult[] = [];
  let watermark: number | null = null;
  let maxSeen = -Infinity;
  const out: BatchResult[] = [];

  batches.forEach((batch, i) => {
    const wmIn = watermark;
    const touched = new Set<number>();
    const droppedWindows = new Set<number>();
    const events: EventResult[] = batch.map((minute) => {
      const window = windowOf(minute);
      trueCounts.set(window, (trueCounts.get(window) ?? 0) + 1);
      const late = wmIn !== null && window + WINDOW_MINUTES <= wmIn;
      const ev: EventResult = {
        minute,
        label: clock(minute),
        window,
        counted: !late,
        olderThanWatermark: !late && wmIn !== null && minute < wmIn,
      };
      if (late) {
        droppedWindows.add(window);
        lost.push(ev);
      } else {
        state.set(window, (state.get(window) ?? 0) + 1);
        touched.add(window);
      }
      maxSeen = Math.max(maxSeen, minute);
      return ev;
    });

    const emittedInBatch: WindowCount[] =
      mode === 'update' ? [...touched].sort((a, b) => a - b).map((w) => ({ window: w, count: state.get(w)! })) : [];
    for (const r of emittedInBatch) sink.set(r.window, r.count);

    const candidate = maxSeen - delay;
    const wmOut = watermark === null || candidate > watermark ? candidate : watermark;
    const closedAfter: WindowCount[] = [...state.entries()]
      .filter(([w]) => w + WINDOW_MINUTES <= wmOut)
      .sort((a, b) => a[0] - b[0])
      .map(([w, c]) => ({ window: w, count: c }));
    for (const c of closedAfter) state.delete(c.window);
    const emittedAfter = mode === 'append' ? closedAfter : [];
    for (const r of emittedAfter) sink.set(r.window, r.count);
    watermark = wmOut;

    out.push({
      index: i + 1,
      watermarkIn: wmIn,
      events,
      droppedKeys: droppedWindows.size,
      emittedInBatch,
      maxSeen,
      watermarkOut: wmOut,
      closedAfter,
      emittedAfter,
      stateRows: state.size,
    });
  });

  const windows = [...new Set(batches.flat().map(windowOf))].sort((a, b) => a - b);
  const openAtEnd = [...state.keys()].sort((a, b) => a - b);
  return {
    inputs,
    batches: out,
    windows,
    sinkCounts: sink,
    trueCounts,
    lost,
    openAtEnd,
    summary: summarize(mode, lost, openAtEnd, windows, sink, trueCounts),
  };
}

function summarize(
  mode: Mode,
  lost: EventResult[],
  openAtEnd: number[],
  windows: number[],
  sink: Map<number, number>,
  truth: Map<number, number>,
): string {
  const total = [...truth.values()].reduce((a, b) => a + b, 0);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    lost.length === 0
      ? `All ${total} orders were counted.`
      : `${lost.length} of ${total} orders were dropped as too late (${lost.map((e) => e.label).join(', ')}), with no error.`,
  ];
  const wrong = windows.filter((w) => sink.has(w) && sink.get(w) !== truth.get(w)).length;
  if (wrong > 0) parts.push(`${plural(wrong, 'window in the sink is', 'windows in the sink are')} lower than a batch recount.`);
  const vanished = windows.filter((w) => !sink.has(w) && !openAtEnd.includes(w)).length;
  if (vanished > 0) parts.push(`${plural(vanished, 'window', 'windows')} never reached the sink, because all ${vanished === 1 ? 'its' : 'their'} orders were dropped.`);
  if (mode === 'append' && openAtEnd.length > 0) {
    parts.push(`${plural(openAtEnd.length, 'window is', 'windows are')} still open: append mode only writes a window once the watermark passes its end.`);
  }
  return parts.join(' ');
}
