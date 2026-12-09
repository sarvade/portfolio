/*
  Logic for <NotInTrace />: why does NOT IN return no rows when the subquery
  holds a NULL, and why doesn't NOT EXISTS?

  SQL uses 3-valued logic. A comparison with NULL is UNKNOWN, AND returns
  FALSE if any input is FALSE, else UNKNOWN if any input is UNKNOWN, else
  TRUE, and WHERE keeps a row only when its condition is TRUE.

  - x NOT IN (v1, v2, ...) means x <> v1 AND x <> v2 AND ... An empty list
    gives TRUE.
  - NOT EXISTS (... WHERE o.customer_id = x) is TRUE when no subquery row
    makes the comparison TRUE. EXISTS is never UNKNOWN.

  These are the rules in the PostgreSQL 16 docs (Subquery Expressions) and
  Spark's NULL semantics page. The widget's results matched DuckDB 2.0.1 and
  Spark 4.3.0 on the post's data, and DuckDB on random datasets.
*/

export type TV = 'TRUE' | 'FALSE' | 'UNKNOWN';
export type Val = number | null;

export interface Customer {
  id: number;
  name: string;
}

export interface Order {
  orderId: number;
  customerId: Val;
}

export const CUSTOMERS: readonly Customer[] = [
  { id: 1, name: 'Ana' },
  { id: 2, name: 'Ben' },
  { id: 3, name: 'Chen' },
  { id: 4, name: 'Dara' },
  { id: 5, name: 'Eli' },
];

/** The post's 6 orders. Order 104 is a guest checkout with no customer. */
export const ORDERS: readonly Order[] = [
  { orderId: 101, customerId: 1 },
  { orderId: 102, customerId: 1 },
  { orderId: 103, customerId: 2 },
  { orderId: 104, customerId: null },
  { orderId: 105, customerId: 2 },
  { orderId: 106, customerId: 4 },
];

export const GUEST_ORDER_ID = 104;

export const QUERIES = ['not_in', 'not_in_filtered', 'not_exists'] as const;
export type Query = (typeof QUERIES)[number];

export const QUERY_LABEL: Record<Query, string> = {
  not_in: 'NOT IN',
  not_in_filtered: 'NOT IN + IS NOT NULL',
  not_exists: 'NOT EXISTS',
};

export const QUERY_SQL: Record<Query, string> = {
  not_in: 'SELECT name FROM customers\nWHERE customer_id NOT IN (SELECT customer_id FROM orders);',
  not_in_filtered:
    'SELECT name FROM customers\nWHERE customer_id NOT IN (\n  SELECT customer_id FROM orders WHERE customer_id IS NOT NULL);',
  not_exists:
    'SELECT name FROM customers c\nWHERE NOT EXISTS (\n  SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id);',
};

const fmt = (v: Val) => (v === null ? 'NULL' : String(v));

export function eq(a: Val, b: Val): TV {
  if (a === null || b === null) return 'UNKNOWN';
  return a === b ? 'TRUE' : 'FALSE';
}

export function not(a: TV): TV {
  return a === 'TRUE' ? 'FALSE' : a === 'FALSE' ? 'TRUE' : 'UNKNOWN';
}

export function and(xs: readonly TV[]): TV {
  if (xs.includes('FALSE')) return 'FALSE';
  if (xs.includes('UNKNOWN')) return 'UNKNOWN';
  return 'TRUE';
}

/** x NOT IN (list). An empty list is TRUE. */
export function notIn(x: Val, list: readonly Val[]): TV {
  return and(list.map((v) => not(eq(x, v))));
}

/** NOT EXISTS (SELECT 1 FROM list WHERE v = x). Never UNKNOWN. */
export function notExists(x: Val, list: readonly Val[]): TV {
  return list.some((v) => eq(v, x) === 'TRUE') ? 'FALSE' : 'TRUE';
}

export interface State {
  query: Query;
  guest: boolean; // is the guest order (customer_id NULL) in the table?
  current: number; // index into CUSTOMERS
}

export const DEFAULT_STATE: State = { query: 'not_in', guest: true, current: 2 };

export interface Term {
  text: string; // e.g. "3 <> NULL"
  value: TV;
}

export interface Row {
  result: TV;
  kept: boolean;
}

export interface View {
  sql: string;
  rows: Row[];
  /** The subquery values the condition is checked against. */
  list: Val[];
  /** Expansion of the condition for the current customer. */
  terms: Term[];
  joiner: string; // how the terms combine, in words
  result: TV;
  kept: boolean;
  summary: string;
}

/** Customers with no orders at all: the answer the query is meant to return. */
export function expected(orders: readonly Order[]): Customer[] {
  return CUSTOMERS.filter((c) => !orders.some((o) => o.customerId === c.id));
}

export function ordersFor(guest: boolean): Order[] {
  return ORDERS.filter((o) => guest || o.orderId !== GUEST_ORDER_ID);
}

function names(cs: readonly Customer[]): string {
  if (cs.length === 0) return 'nobody';
  if (cs.length === 1) return cs[0].name;
  return `${cs
    .slice(0, -1)
    .map((c) => c.name)
    .join(', ')} and ${cs[cs.length - 1].name}`;
}

export function view(s: State): View {
  const orders = ordersFor(s.guest);
  const all = orders.map((o) => o.customerId);
  const list = s.query === 'not_in_filtered' ? all.filter((v) => v !== null) : all;
  const evaluate = (x: Val): TV => (s.query === 'not_exists' ? notExists(x, list) : notIn(x, list));

  const rows = CUSTOMERS.map((c) => {
    const result = evaluate(c.id);
    return { result, kept: result === 'TRUE' };
  });

  const x = CUSTOMERS[s.current].id;
  let terms: Term[];
  let joiner: string;
  if (s.query === 'not_exists') {
    terms = list.map((v) => ({ text: `${fmt(v)} = ${x}`, value: eq(v, x) }));
    joiner = 'NOT EXISTS is TRUE when no order row makes the match TRUE. UNKNOWN is not a match.';
  } else {
    terms = list.map((v) => ({ text: `${x} <> ${fmt(v)}`, value: not(eq(x, v)) }));
    joiner = 'NOT IN joins these with AND: any FALSE gives FALSE, else any UNKNOWN gives UNKNOWN.';
  }
  const result = rows[s.current].result;

  const kept = CUSTOMERS.filter((_, i) => rows[i].kept);
  const want = expected(orders);
  const right = kept.length === want.length && kept.every((c, i) => c.id === want[i].id);
  const summary =
    `${QUERY_LABEL[s.query]} returns ${kept.length} of ${CUSTOMERS.length} customers` +
    (kept.length ? `: ${names(kept)}. ` : '. ') +
    (right
      ? 'Correct: those are the customers who never ordered.'
      : `Wrong: ${names(want)} never ordered.`);

  return {
    sql: QUERY_SQL[s.query],
    rows,
    list,
    terms,
    joiner,
    result,
    kept: result === 'TRUE',
    summary,
  };
}
