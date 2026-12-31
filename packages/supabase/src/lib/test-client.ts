import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";

export type TestRow = Record<string, unknown>;
type TableName = keyof Database["public"]["Tables"];

/** One `column.op.value` term of an `or()` filter: `is.null`, `eq` and `gt` (a timestamp). */
function orTermMatches(row: TestRow, term: string): boolean {
  const [column, operator, ...rest] = term.split(".");
  const actual = row[column!];
  const value = rest.join(".");
  if (operator === "is" && value === "null") return actual === null;
  if (operator === "eq") return actual === value;
  if (operator === "gt") return typeof actual === "string" && Date.parse(actual) > Date.parse(value);
  throw new Error(`or() term not supported: ${term}`);
}

/**
 * In-memory client for query tests: it applies the filters, updates and
 * deletes a query asks for to `tables`, so a test can check which rows a query
 * reaches. Only the calls listed here exist; anything else throws. `select()`
 * keeps every column, and `order()` keeps the order of the array. `eq()` and
 * `in()` on `relation.column` read the row's embedded `relation` object, like a filter
 * on an `!inner` embed, or else the row of table `relation` that `node_id`
 * points to.
 */
export function createTestClient(tables: Partial<Record<TableName, TestRow[]>>): SupabaseClient<Database> {
  const read = (row: TestRow, column: string): unknown => {
    const [relation, embedded] = column.split(".");
    if (embedded === undefined) return row[column];
    const related = row[relation!] ?? tables[relation as TableName]?.find((other) => other.id === row.node_id);
    return related && typeof related === "object" ? (related as TestRow)[embedded] : undefined;
  };

  const from = (table: TableName) => {
    const filters: ((row: TestRow) => boolean)[] = [];
    let update: TestRow | null = null;
    let remove = false;
    let first = 0;
    let max = Number.POSITIVE_INFINITY;

    const where = (matches: (row: TestRow) => boolean) => {
      filters.push(matches);
      return query;
    };
    const run = () => {
      const rows = tables[table] ?? [];
      const matched = rows.filter((row) => filters.every((matches) => matches(row))).slice(first, first + max);
      if (update) for (const row of matched) Object.assign(row, update);
      if (remove) tables[table] = rows.filter((row) => !matched.includes(row));
      return { data: matched.map((row) => ({ ...row })), count: matched.length, error: null };
    };

    const query = {
      select: () => query,
      order: () => query,
      limit: (count: number) => {
        max = count;
        return query;
      },
      range: (from: number, to: number) => {
        first = from;
        max = to - from + 1;
        return query;
      },
      update: (values: TestRow) => {
        update = values;
        return query;
      },
      insert: async (values: TestRow) => {
        (tables[table] ??= []).push({ created_at: new Date().toISOString(), ...values });
        return { error: null };
      },
      // Only with `ignoreDuplicates`: a row with the same key stays as it is.
      upsert: async (values: TestRow, { onConflict }: { onConflict: string; ignoreDuplicates: true }) => {
        const rows = (tables[table] ??= []);
        if (!rows.some((row) => row[onConflict] === values[onConflict])) rows.push({ ...values });
        return { error: null };
      },
      delete: () => {
        remove = true;
        return query;
      },
      eq: (column: string, value: unknown) => where((row) => read(row, column) === value),
      match: (values: TestRow) => where((row) => Object.entries(values).every(([column, value]) => row[column] === value)),
      neq: (column: string, value: unknown) => where((row) => row[column] !== value),
      is: (column: string, value: null) => where((row) => row[column] === value),
      // Only `not(column, "is", null)`.
      not: (column: string, operator: "is", value: null) => where((row) => row[column] !== value),
      or: (terms: string) => where((row) => terms.split(",").some((term) => orTermMatches(row, term))),
      in: (column: string, values: unknown[]) => where((row) => values.includes(read(row, column))),
      // Timestamps only: null is never later than anything, as in SQL.
      gt: (column: string, value: string) =>
        where((row) => typeof row[column] === "string" && Date.parse(row[column]) > Date.parse(value)),
      gte: (column: string, value: string) =>
        where((row) => typeof row[column] === "string" && Date.parse(row[column]) >= Date.parse(value)),
      lt: (column: string, value: string) =>
        where((row) => typeof row[column] === "string" && Date.parse(row[column]) < Date.parse(value)),
      maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (resolve: (result: ReturnType<typeof run>) => unknown) => resolve(run()),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

/** What a query sent to PostgREST. */
export interface TestRequest {
  method: string;
  /** The table, or `rpc/<function>`. */
  path: string;
  params: Record<string, string>;
  body: unknown;
}

/** The rows (or value) PostgREST answers, or its error. */
export type TestAnswer = { data: unknown } | { error: { code: string; message?: string; details?: string } };

/**
 * A real client without a database: every request is kept in `requests` and
 * gets the next of `answers`. For what a query asks for (its columns, a
 * function's arguments) and what it makes of an answer.
 */
export function createAnsweringClient(answers: TestAnswer[]): { client: SupabaseClient<Database>; requests: TestRequest[] } {
  const requests: TestRequest[] = [];
  const left = [...answers];
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    requests.push({
      method: init.method ?? "GET",
      path: url.pathname.replace("/rest/v1/", ""),
      params: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const answer = left.shift();
    if (!answer) throw new Error(`No answer left for ${url.pathname}`);
    return "error" in answer ? Response.json(answer.error, { status: 400 }) : Response.json(answer.data);
  };
  const client = createClient<Database>("http://db.test", "key", {
    global: { fetch: fetch as unknown as typeof globalThis.fetch },
  });
  return { client, requests };
}
