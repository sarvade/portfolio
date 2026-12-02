/*
  Logic for <JoinFanout />: what happens to row counts and totals when you
  join tables that sit at different grains?

  The data is the post's running example: 2 orders, 4 order lines and 3
  shipped packages. Each mode is one query. The engine is a plain nested-loop
  join over the arrays, written to match SQL inner-join semantics, so it
  works for any dataset. The widget uses TOY; the tests also run it against
  random datasets and compare every total with DuckDB.

  A measure cell is flagged "repeated" when an earlier result row already
  carried the same source value (the same order's shipping_fee, or the same
  line's amount). Those repeats are exactly what SUM() double counts.
*/

export interface Order {
  orderId: number;
  shippingFee: number;
}
export interface Line {
  orderId: number;
  lineNo: number;
  product: string;
  amount: number;
}
export interface Shipment {
  orderId: number;
  packageId: string;
}
export interface Dataset {
  orders: readonly Order[];
  lines: readonly Line[];
  shipments: readonly Shipment[];
}

export const TOY: Dataset = {
  orders: [
    { orderId: 1001, shippingFee: 10 },
    { orderId: 1002, shippingFee: 5 },
  ],
  lines: [
    { orderId: 1001, lineNo: 1, product: 'Book', amount: 20 },
    { orderId: 1001, lineNo: 2, product: 'Mug', amount: 15 },
    { orderId: 1001, lineNo: 3, product: 'Poster', amount: 5 },
    { orderId: 1002, lineNo: 1, product: 'Lamp', amount: 30 },
  ],
  shipments: [
    { orderId: 1001, packageId: 'PKG-A' },
    { orderId: 1001, packageId: 'PKG-B' },
    { orderId: 1002, packageId: 'PKG-C' },
  ],
};

export const MODES = ['lines', 'header', 'allocated', 'fact2fact', 'drillacross'] as const;
export type Mode = (typeof MODES)[number];

export const MODE_LABEL: Record<Mode, string> = {
  lines: 'Lines only',
  header: '+ orders',
  allocated: '+ orders, allocated',
  fact2fact: '+ shipments',
  drillacross: 'Drill across',
};

export const MODE_SQL: Record<Mode, string> = {
  lines: 'SELECT * FROM order_lines',
  header: 'SELECT l.*, o.shipping_fee\nFROM order_lines l JOIN orders o USING (order_id)',
  allocated:
    'SELECT l.*, o.shipping_fee * l.amount\n  / SUM(l.amount) OVER (PARTITION BY l.order_id) AS shipping\nFROM order_lines l JOIN orders o USING (order_id)',
  fact2fact: 'SELECT l.*, s.package_id\nFROM order_lines l JOIN shipments s USING (order_id)',
  drillacross:
    'WITH r AS (SELECT order_id, SUM(amount) AS revenue\n           FROM order_lines GROUP BY order_id),\n     p AS (SELECT order_id, COUNT(*) AS packages\n           FROM shipments GROUP BY order_id)\nSELECT * FROM r JOIN p USING (order_id)',
};

export interface Cell {
  text: string;
  /** true when an earlier row already carried this same source value */
  repeated?: boolean;
  num?: boolean;
}
export interface Total {
  label: string;
  got: number;
  truth: number;
  money: boolean;
}
export interface View {
  mode: Mode;
  sql: string;
  /** what one result row means */
  grain: string;
  columns: string[];
  numeric: boolean[];
  rows: Cell[][];
  totals: Total[];
  summary: string;
}

const money = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? `$${r}` : `$${r.toFixed(2)}`;
};

/** The correct totals, each computed at its own grain. */
export function truth(d: Dataset) {
  return {
    revenue: d.lines.reduce((s, l) => s + l.amount, 0),
    // only orders that have at least one line, so inner-join modes compare like for like
    shipping: d.orders.filter((o) => d.lines.some((l) => l.orderId === o.orderId)).reduce((s, o) => s + o.shippingFee, 0),
    packages: d.shipments.length,
    lineCount: d.lines.length,
  };
}

/** Raw result rows of each query, before formatting. Exported for the tests. */
export function run(d: Dataset, mode: Mode) {
  switch (mode) {
    case 'lines':
      return d.lines.map((l) => ({ l }));
    case 'header':
    case 'allocated': {
      const out: { l: Line; o: Order; alloc: number }[] = [];
      for (const l of d.lines)
        for (const o of d.orders)
          if (o.orderId === l.orderId) {
            const orderTotal = d.lines.filter((x) => x.orderId === l.orderId).reduce((s, x) => s + x.amount, 0);
            out.push({ l, o, alloc: orderTotal === 0 ? 0 : (o.shippingFee * l.amount) / orderTotal });
          }
      return out;
    }
    case 'fact2fact': {
      const out: { l: Line; s: Shipment }[] = [];
      for (const l of d.lines) for (const s of d.shipments) if (s.orderId === l.orderId) out.push({ l, s });
      return out;
    }
    case 'drillacross': {
      const ids = [...new Set(d.lines.map((l) => l.orderId))].sort((a, b) => a - b);
      return ids
        .map((orderId) => ({
          orderId,
          revenue: d.lines.filter((l) => l.orderId === orderId).reduce((s, l) => s + l.amount, 0),
          packages: d.shipments.filter((s) => s.orderId === orderId).length,
        }))
        .filter((r) => r.packages > 0); // inner join: orders with no package drop out
    }
  }
}

/** Totals a SUM()/COUNT() over the query result would return. */
export function totals(d: Dataset, mode: Mode) {
  const t = truth(d);
  switch (mode) {
    case 'lines': {
      const r = run(d, mode) as { l: Line }[];
      return { rows: r.length, revenue: r.reduce((s, x) => s + x.l.amount, 0), truth: t };
    }
    case 'header': {
      const r = run(d, mode) as { l: Line; o: Order }[];
      return {
        rows: r.length,
        revenue: r.reduce((s, x) => s + x.l.amount, 0),
        shipping: r.reduce((s, x) => s + x.o.shippingFee, 0),
        truth: t,
      };
    }
    case 'allocated': {
      const r = run(d, mode) as { l: Line; alloc: number }[];
      return {
        rows: r.length,
        revenue: r.reduce((s, x) => s + x.l.amount, 0),
        shipping: r.reduce((s, x) => s + x.alloc, 0),
        truth: t,
      };
    }
    case 'fact2fact': {
      const r = run(d, mode) as { l: Line; s: Shipment }[];
      return { rows: r.length, revenue: r.reduce((s, x) => s + x.l.amount, 0), packages: r.length, truth: t };
    }
    case 'drillacross': {
      const r = run(d, mode) as { revenue: number; packages: number }[];
      return {
        rows: r.length,
        revenue: r.reduce((s, x) => s + x.revenue, 0),
        packages: r.reduce((s, x) => s + x.packages, 0),
        truth: t,
      };
    }
  }
}

export function view(mode: Mode, d: Dataset = TOY): View {
  const t = totals(d, mode);
  const tr = t.truth;
  const seenLine = new Set<string>();
  const seenOrder = new Set<number>();
  const lineKey = (l: Line) => `${l.orderId}/${l.lineNo}`;
  const amountCell = (l: Line): Cell => {
    const k = lineKey(l);
    const repeated = seenLine.has(k);
    seenLine.add(k);
    return { text: money(l.amount), num: true, repeated };
  };
  const base = (l: Line): Cell[] => [{ text: String(l.orderId) }, { text: String(l.lineNo) }, { text: l.product }];

  let columns: string[];
  let rows: Cell[][];
  let grain: string;
  const out: Total[] = [];

  if (mode === 'lines') {
    const r = run(d, mode) as { l: Line }[];
    columns = ['order_id', 'line_no', 'product', 'amount'];
    rows = r.map((x) => [...base(x.l), amountCell(x.l)]);
    grain = 'one row per order line';
  } else if (mode === 'header' || mode === 'allocated') {
    const r = run(d, mode) as { l: Line; o: Order; alloc: number }[];
    columns = ['order_id', 'line_no', 'product', 'amount', mode === 'header' ? 'shipping_fee' : 'shipping'];
    rows = r.map((x) => {
      const repeated = mode === 'header' && seenOrder.has(x.o.orderId);
      seenOrder.add(x.o.orderId);
      return [
        ...base(x.l),
        amountCell(x.l),
        { text: money(mode === 'header' ? x.o.shippingFee : x.alloc), num: true, repeated },
      ];
    });
    grain = 'one row per order line';
  } else if (mode === 'fact2fact') {
    const r = run(d, mode) as { l: Line; s: Shipment }[];
    columns = ['order_id', 'line_no', 'product', 'amount', 'package_id'];
    rows = r.map((x) => [...base(x.l), amountCell(x.l), { text: x.s.packageId }]);
    grain = 'one row per order line per package (nobody asked for this)';
  } else {
    const r = run(d, mode) as { orderId: number; revenue: number; packages: number }[];
    columns = ['order_id', 'revenue', 'packages'];
    rows = r.map((x) => [
      { text: String(x.orderId) },
      { text: money(x.revenue), num: true },
      { text: String(x.packages), num: true },
    ]);
    grain = 'one row per order';
  }

  out.push({ label: 'SUM(revenue)', got: t.revenue, truth: tr.revenue, money: true });
  if ('shipping' in t && t.shipping !== undefined)
    out.push({ label: 'SUM(shipping)', got: t.shipping, truth: tr.shipping, money: true });
  if ('packages' in t && t.packages !== undefined)
    out.push({ label: 'Packages', got: t.packages, truth: tr.packages, money: false });

  const wrong = out.filter((x) => Math.abs(x.got - x.truth) > 1e-9);
  const fmt = (x: Total, v: number) => (x.money ? money(v) : String(v));
  let summary: string;
  if (wrong.length === 0) {
    summary =
      mode === 'drillacross'
        ? `Each fact is summed at its own grain first, then joined: ${rows.length} rows, one per order, and every total is right.`
        : mode === 'allocated'
          ? `Still ${rows.length} rows. Each line carries its share of the fee, so the shares add back up to ${money(tr.shipping)}.`
          : `${rows.length} rows, one per line. Nothing is repeated, so the totals are right.`;
  } else {
    summary =
      `${rows.length} rows. ` +
      wrong.map((x) => `${x.label} says ${fmt(x, x.got)}, the truth is ${fmt(x, x.truth)}`).join('. ') +
      '. The highlighted values are copies: SUM() adds them again, and COUNT() counts every copied row.';
  }

  return {
    mode,
    sql: MODE_SQL[mode],
    grain,
    columns,
    numeric: columns.map((_, i) => rows[0]?.[i]?.num === true),
    rows,
    totals: out,
    summary,
  };
}

export const DEFAULT_MODE: Mode = 'fact2fact';
