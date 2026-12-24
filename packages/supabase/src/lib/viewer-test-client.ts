import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";
import { createServerTestClient, type TestRow } from "./server-test-client";

type TableName = keyof Database["public"]["Tables"];

/** The keys the database takes one row of, and which rows a key counts. */
const KEYS: Partial<Record<TableName, { columns: string[]; counts?: (row: TestRow) => boolean }[]>> = {
  discord_role_grants: [
    { columns: ["source_key"] },
    {
      columns: ["rule_id", "twitch_user_id"],
      counts: (row) => row.source === "reward" && ["waiting", "give", "active"].includes(row.state as string),
    },
  ],
  discord_role_rules: [
    { columns: ["guild_id", "kind", "sub_tier"], counts: (row) => row.kind !== "reward" },
    { columns: ["guild_id", "reward_id"], counts: (row) => row.kind === "reward" },
  ],
  discord_invite_joins: [{ columns: ["guild_id", "discord_user_id"], counts: (row) => row.left_at === null }],
};

/** Column defaults, and what is null when it is left out. */
const DEFAULTS: Partial<Record<TableName, TestRow>> = {
  discord_role_grants: {
    discord_user_id: null,
    twitch_user_id: null,
    rule_id: null,
    already_had: null,
    grant_days: null,
    give_before: null,
    expires_at: null,
    attempts: 0,
    claimed_at: null,
  },
  discord_role_rules: { sub_tier: null, reward_id: null },
  discord_invite_joins: { left_at: null },
  discord_invite_links: { name: null, source: "discord", gone_at: null },
  discord_message_schedules: {
    last_message_ids: [],
    claimed_at: null,
    attempts: 0,
    first_tried_at: null,
    failures: 0,
    last_error: null,
  },
};

/** The calls of a query that this client changes; the others stay the ones of createServerTestClient(). */
interface Chain {
  insert: (values: TestRow) => unknown;
  upsert: (values: TestRow | TestRow[], options: { onConflict: string }) => unknown;
  update: (values: TestRow) => unknown;
  in: (column: string, values: unknown[]) => unknown;
  or: (terms: string) => unknown;
  overrideTypes: () => unknown;
}

const DUPLICATE = {
  data: null,
  count: 0,
  error: { code: "23505", message: "duplicate key value violates unique constraint" },
};

/** An `or()` of "<column>.is.null" and "<column>.gt.<timestamp>". */
const matchesOne = (row: TestRow, terms: string) =>
  terms.split(",").some((term) => {
    const [column = "", operator, ...value] = term.split(".");
    const actual = row[column] ?? null;
    if (operator === "is") return actual === null;
    if (operator === "gt") return actual !== null && Date.parse(actual as string) > Date.parse(value.join("."));
    throw new Error(`or() term not supported: ${term}`);
  });

/**
 * createServerTestClient() with what the tables of viewers, role grants,
 * invites and timed messages need on top: several keys on one table, keys that
 * only count some rows, writes of many rows, and an updated_at that changes
 * with each update. A function with a list in `answers` can be filtered,
 * ordered and paged like a table.
 */
export function createViewerTestClient(
  tables: Partial<Record<TableName, TestRow[]>>,
  answers: Record<string, unknown> = {},
) {
  const base = createServerTestClient(tables, answers);
  let changes = 0;
  const stamp = () => new Date(Date.now() + ++changes).toISOString();

  const from = (table: TableName): Chain => {
    const chain = base.client.from(table) as unknown as Chain;
    const rowsOf = () => tables[table] ?? [];
    const complete = (values: TestRow): TestRow => ({ updated_at: stamp(), ...DEFAULTS[table], ...values });
    const isTaken = (row: TestRow) =>
      (KEYS[table] ?? []).some(({ columns, counts = () => true }) => {
        // As in SQL, null is never the same as null; a rule without a tier counts as one tier.
        if (!counts(row) || columns.some((column) => row[column] == null && column !== "sub_tier")) return false;
        return rowsOf().some((other) => counts(other) && columns.every((column) => other[column] === row[column]));
      });
    const { insert, upsert, update } = chain;

    chain.insert = (values: TestRow) => {
      const row = complete(values);
      if (!isTaken(row)) return insert(row);
      return Object.assign(Promise.resolve(DUPLICATE), { select: () => ({ single: async () => DUPLICATE }) });
    };
    chain.upsert = (values: TestRow | TestRow[], options: { onConflict: string }) => {
      const keys = options.onConflict.split(",");
      for (const value of [values].flat()) {
        const isNew = !rowsOf().some((other) => keys.every((key) => other[key] === value[key]));
        upsert(isNew ? complete(value) : { ...value, updated_at: stamp() }, options);
      }
      return chain;
    };
    chain.update = (values: TestRow) => update({ ...values, updated_at: stamp() });
    chain.or = (terms: string) => {
      const found = rowsOf().filter((row) => matchesOne(row, terms));
      return chain.in(
        "id",
        found.map((row) => row.id),
      );
    };
    chain.overrideTypes = () => chain;
    return chain;
  };

  const client = {
    from,
    rpc: (name: string, args: TestRow = {}) => {
      const answer = answers[name];
      if (!Array.isArray(answer)) return base.client.rpc(name as never, args as never);
      base.calls.push({ name, args });
      tables[name as TableName] = answer;
      return from(name as TableName);
    },
  } as unknown as SupabaseClient<Database>;
  return { ...base, client };
}
