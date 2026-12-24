import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";

export type TestRow = Record<string, unknown>;
type TableName = keyof Database["public"]["Tables"];
type Answer = { data: unknown; count: number; error: { code: string; message: string } | null };

/** The keys of which the database takes one row, for the tables the tests insert into. */
const UNIQUE: Partial<Record<TableName, string[]>> = {
  discord_alert_targets: ["guild_id", "broadcaster_id"],
  discord_alert_posts: ["target_id", "stream_id"],
  discord_clip_posts: ["rule_id", "twitch_clip_id"],
  discord_recap_posts: ["guild_id", "stream_id"],
  discord_schedule_events: ["guild_id", "twitch_segment_id"],
  discord_server_problems: ["guild_id", "feature", "code", "subject_id"],
  discord_blocked_servers: ["guild_id"],
  discord_stat_channels: ["channel_id"],
};

/** Column defaults the queries count on. */
const DEFAULTS: Partial<Record<TableName, TestRow>> = {
  discord_alert_posts: { state: "sending", message_id: null, ended_at: null },
  discord_clip_posts: { state: "sending" },
  discord_recap_posts: { state: "waiting" },
  discord_schedule_events: { state: "creating" },
};

const ONE_PER_SERVER = ["discord_servers", "discord_server_settings"];

function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const [x, y] = [String(a), String(b)];
  const [timeX, timeY] = [Date.parse(x), Date.parse(y)];
  // Only whole timestamps are compared as times.
  if (x.includes("T") && y.includes("T") && !Number.isNaN(timeX) && !Number.isNaN(timeY)) return timeX - timeY;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * In-memory database for the tests of streamers' Discord servers: it applies
 * the filters, order, pages, writes and unique keys a query asks for, so a
 * test checks which rows a query reaches and what it leaves behind in
 * `tables`. An embedded table (`discord_servers!inner(...)`) is found by
 * guild_id, unless the row holds it already.
 *
 * `active_discord_servers` answers the servers in `tables` that have their
 * switch on and no removed_at or access_lost_at. Other functions answer what
 * is in `answers`; `calls` has each call with its arguments.
 */
export function createServerTestClient(tables: Partial<Record<TableName, TestRow[]>>, answers: Record<string, unknown> = {}) {
  const calls: { name: string; args: TestRow }[] = [];

  const embed = (row: TestRow, relation: string): unknown => {
    if (row[relation] !== undefined) return row[relation];
    const related = (tables[relation as TableName] ?? []).filter((other) => other.guild_id === row.guild_id);
    return ONE_PER_SERVER.includes(relation) ? (related[0] ?? null) : related;
  };

  const query = (source: () => TestRow[], table: TableName | null) => {
    const filters: ((row: TestRow) => boolean)[] = [];
    const orders: { column: string; ascending: boolean }[] = [];
    let embeds: string[] = [];
    let update: TestRow | null = null;
    let remove = false;
    let written: Answer | null = null;
    let [first, max] = [0, 1000];

    const read = (row: TestRow, column: string): unknown => {
      const [relation, field] = column.split(".");
      if (field === undefined) return row[column];
      // PostgREST can't do this for a function call: it looks for the column in the function's own rows.
      if (!table) throw new Error(`column pgrst_call.${field} does not exist`);
      return (embed(row, relation!) as TestRow | null)?.[field];
    };
    const where = (matches: (row: TestRow) => boolean) => {
      filters.push(matches);
      return chain;
    };
    const compareWith = (column: string, value: unknown, holds: (difference: number) => boolean) =>
      where((row) => read(row, column) != null && holds(compare(read(row, column), value)));

    const run = (): Answer => {
      if (written) return written;
      const matched = source().filter((row) => filters.every((matches) => matches(row)));
      if (update) {
        for (const row of matched) {
          const clash = findDuplicate(table!, { ...row, ...update }, row);
          if (clash) return clash;
          Object.assign(row, update);
        }
      }
      if (remove) tables[table!] = source().filter((row) => !matched.includes(row));
      const rows = matched
        .map((row): TestRow => ({ ...row, ...Object.fromEntries(embeds.map((relation) => [relation, embed(row, relation)])) }))
        .filter((row) => embeds.every((relation) => row[relation] !== null && (row[relation] as unknown[]).length !== 0))
        .sort((a, b) => {
          for (const { column, ascending } of orders) {
            const difference = compare(a[column], b[column]);
            if (difference) return ascending ? difference : -difference;
          }
          return 0;
        });
      return { data: rows.slice(first, first + max), count: rows.length, error: null };
    };
    const one = (answer: Answer): Answer =>
      answer.error ? answer : { ...answer, data: (Array.isArray(answer.data) ? answer.data[0] : answer.data) ?? null };

    const chain = {
      select: (columns = "*") => {
        embeds = [...columns.matchAll(/(\w+)!inner\(/g)].map((match) => match[1]!);
        return chain;
      },
      insert: (values: TestRow) => {
        written = insertRow(table!, values);
        return chain;
      },
      upsert: (values: TestRow, { onConflict, ignoreDuplicates }: { onConflict: string; ignoreDuplicates?: boolean }) => {
        const keys = onConflict.split(",");
        const existing = (tables[table!] ?? []).find((row) => keys.every((key) => row[key] === values[key]));
        if (!existing) written = insertRow(table!, values);
        else {
          if (!ignoreDuplicates) Object.assign(existing, values);
          written = { data: ignoreDuplicates ? [] : [existing], count: 1, error: null };
        }
        return chain;
      },
      update: (values: TestRow) => {
        update = values;
        return chain;
      },
      delete: () => {
        remove = true;
        return chain;
      },
      eq: (column: string, value: unknown) => where((row) => read(row, column) === value),
      neq: (column: string, value: unknown) => where((row) => read(row, column) !== value),
      match: (values: TestRow) => where((row) => Object.entries(values).every(([column, value]) => row[column] === value)),
      is: (column: string, value: null) => where((row) => (read(row, column) ?? null) === value),
      not: (column: string, _operator: "is", value: null) => where((row) => (read(row, column) ?? null) !== value),
      in: (column: string, values: readonly unknown[]) => where((row) => values.includes(read(row, column))),
      contains: (column: string, values: unknown[]) =>
        where((row) => values.every((value) => (row[column] as unknown[]).includes(value))),
      gt: (column: string, value: unknown) => compareWith(column, value, (difference) => difference > 0),
      gte: (column: string, value: unknown) => compareWith(column, value, (difference) => difference >= 0),
      lt: (column: string, value: unknown) => compareWith(column, value, (difference) => difference < 0),
      // Only "<column>.is.null" and "<column>.lt.<timestamp>".
      or: (terms: string) =>
        where((row) =>
          terms.split(",").some((term) => {
            const [column = "", operator, ...value] = term.split(".");
            const actual = row[column] ?? null;
            return operator === "is" ? actual === null : actual !== null && compare(actual, value.join(".")) < 0;
          }),
        ),
      order: (column: string, { ascending = true }: { ascending?: boolean } = {}) => {
        orders.push({ column, ascending });
        return chain;
      },
      limit: (count: number) => {
        max = count;
        return chain;
      },
      range: (from: number, to: number) => {
        [first, max] = [from, to - from + 1];
        return chain;
      },
      single: async () => one(run()),
      maybeSingle: async () => one(run()),
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST query runs when it is awaited.
      then: (resolve: (answer: Answer) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return chain;
  };

  const findDuplicate = (table: TableName, row: TestRow, self?: TestRow): Answer | null => {
    const key = UNIQUE[table];
    const duplicate = key && (tables[table] ?? []).some((other) => other !== self && key.every((column) => other[column] === row[column]));
    return duplicate ? { data: null, count: 0, error: { code: "23505", message: "duplicate key value violates unique constraint" } } : null;
  };

  const insertRow = (table: TableName, values: TestRow): Answer => {
    const rows = (tables[table] ??= []);
    const row = { id: `${table}-${rows.length + 1}`, created_at: new Date().toISOString(), ...DEFAULTS[table], ...values };
    const duplicate = findDuplicate(table, row);
    if (duplicate) return duplicate;
    rows.push(row);
    return { data: [{ ...row }], count: 1, error: null };
  };

  const activeServers = (feature: unknown): TestRow[] =>
    (tables.discord_servers ?? []).filter(
      (server) =>
        !server.removed_at &&
        !server.access_lost_at &&
        (feature === undefined || (embed(server, "discord_server_settings") as TestRow | null)?.[`${feature}_enabled`] === true),
    );

  const client = {
    from: (table: TableName) => query(() => tables[table] ?? [], table),
    rpc: (name: string, args: TestRow = {}) => {
      calls.push({ name, args });
      if (name === "active_discord_servers") return query(() => activeServers(args.p_feature), null);
      const data = answers[name] ?? null;
      return Object.assign(Promise.resolve({ data, error: null }), { single: async () => ({ data, error: null }) });
    },
  } as unknown as SupabaseClient<Database>;
  return { client, tables, calls };
}
