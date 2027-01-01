import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";

export type TestRow = Record<string, unknown>;
type TableName = keyof Database["public"]["Tables"];
type Answer = { data: unknown; count: number; error: { code: string; message: string } | null };

/** A key the database takes one row of. `counts`: only among these rows. */
interface UniqueKey {
  columns: string[];
  counts?: (row: TestRow) => boolean;
}

/** For the tables the tests insert into. */
const UNIQUE: Partial<Record<TableName, UniqueKey[]>> = {
  discord_alert_targets: [{ columns: ["guild_id", "broadcaster_id"] }],
  discord_alert_posts: [{ columns: ["target_id", "stream_id"] }],
  discord_clip_posts: [{ columns: ["rule_id", "twitch_clip_id"] }],
  discord_recap_posts: [{ columns: ["guild_id", "stream_id"] }],
  discord_schedule_events: [{ columns: ["guild_id", "twitch_segment_id"] }],
  discord_server_problems: [{ columns: ["guild_id", "feature", "code", "subject_id"] }],
  discord_blocked_servers: [{ columns: ["guild_id"] }],
  discord_stat_channels: [{ columns: ["channel_id"] }],
  discord_ticket_panels: [{ columns: ["guild_id", "name"] }],
  discord_role_grants: [{ columns: ["source_key"] }],
  discord_role_rules: [
    // A rule without a tier counts as one tier.
    { columns: ["guild_id", "kind", "sub_tier"], counts: (row) => row.kind !== "reward" },
    { columns: ["guild_id", "reward_id"], counts: (row) => row.kind === "reward" },
  ],
  discord_invite_joins: [{ columns: ["guild_id", "discord_user_id"], counts: (row) => row.left_at === null && row.discord_user_id !== null }],
};

/** Column defaults the queries count on, and what is null when it is left out. */
const DEFAULTS: Partial<Record<TableName, TestRow>> = {
  discord_alert_posts: { state: "sending", message_id: null, ended_at: null },
  discord_clip_posts: { state: "sending" },
  discord_recap_posts: { state: "waiting" },
  discord_schedule_events: { state: "creating" },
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
  },
};

/** The tables whose queries count on updated_at: another one for each change. */
const STAMPED: TableName[] = ["discord_role_grants", "discord_invite_links"];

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

/** The alternatives of an or(). One is a term, or `and(...)` with more of them. */
const orTerms = (terms: string): string[][] =>
  [...terms.matchAll(/and\(([^)]*)\)|[^,]+/g)].map(([term, all]) => (all ?? term).split(","));

/** Only `<column>.is.null`, and lt, gt, eq and gte with a number or a timestamp. */
function holdsTerm(row: TestRow, term: string): boolean {
  const [column = "", operator, ...rest] = term.split(".");
  const actual = row[column] ?? null;
  if (operator === "is") return actual === null;
  if (actual === null) return false;
  const value = rest.join(".");
  const difference = compare(actual, typeof actual === "number" ? Number(value) : value);
  switch (operator) {
    case "lt":
      return difference < 0;
    case "gt":
      return difference > 0;
    case "eq":
      return difference === 0;
    case "gte":
      return difference >= 0;
    default:
      throw new Error(`or() term not supported: ${term}`);
  }
}

/**
 * In-memory database for the tests of streamers' Discord servers: it applies
 * the filters, order, pages, writes and unique keys a query asks for, so a
 * test checks which rows a query reaches and what it leaves behind in
 * `tables`. An embedded table (`discord_servers!inner(...)`) is found by
 * guild_id, unless the row holds it already.
 *
 * `active_discord_servers` answers the servers in `tables` that have their
 * switch on and no removed_at or access_lost_at, and `linked_discord_users`
 * who has a row in discord_viewer_links. Other functions answer what
 * is in `answers`, and a list in there can be filtered, ordered and paged like
 * a table; `calls` has each call with its arguments.
 */
export function createServerTestClient(tables: Partial<Record<TableName, TestRow[]>>, answers: Record<string, unknown> = {}) {
  const calls: { name: string; args: TestRow }[] = [];
  let changes = 0;
  const stamp = (table: TableName): TestRow =>
    STAMPED.includes(table) ? { updated_at: new Date(Date.now() + ++changes).toISOString() } : {};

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
      upsert: (values: TestRow | TestRow[], { onConflict, ignoreDuplicates }: { onConflict: string; ignoreDuplicates?: boolean }) => {
        const keys = onConflict.split(",");
        const upsertRow = (value: TestRow): Answer => {
          const existing = (tables[table!] ?? []).find((row) => keys.every((key) => row[key] === value[key]));
          if (!existing) return insertRow(table!, value);
          if (ignoreDuplicates) return { data: [], count: 0, error: null };
          Object.assign(existing, value, stamp(table!));
          return { data: [existing], count: 1, error: null };
        };
        const answers = [values].flat().map(upsertRow);
        written = answers.find((answer) => answer.error) ?? {
          data: answers.flatMap((answer) => answer.data),
          count: answers.length,
          error: null,
        };
        return chain;
      },
      update: (values: TestRow) => {
        update = { ...values, ...stamp(table!) };
        return chain;
      },
      delete: () => {
        remove = true;
        return chain;
      },
      eq: (column: string, value: unknown) => where((row) => read(row, column) === value),
      neq: (column: string, value: unknown) => where((row) => read(row, column) !== value),
      // Only a text anywhere in the column: `%text%`, with \ before a % or _ of the text itself.
      ilike: (column: string, pattern: string) => {
        const [, text] = /^%((?:[^%_\\]|\\.)*)%$/s.exec(pattern) ?? [];
        if (text === undefined) throw new Error(`ilike() pattern not supported: ${pattern}`);
        const wanted = text.replace(/\\(.)/gs, "$1").toLowerCase();
        return where((row) => String(read(row, column) ?? "").toLowerCase().includes(wanted));
      },
      match: (values: TestRow) => where((row) => Object.entries(values).every(([column, value]) => row[column] === value)),
      is: (column: string, value: null) => where((row) => (read(row, column) ?? null) === value),
      not: (column: string, _operator: "is", value: null) => where((row) => (read(row, column) ?? null) !== value),
      in: (column: string, values: readonly unknown[]) => where((row) => values.includes(read(row, column))),
      contains: (column: string, values: unknown[]) =>
        where((row) => values.every((value) => (row[column] as unknown[]).includes(value))),
      gt: (column: string, value: unknown) => compareWith(column, value, (difference) => difference > 0),
      gte: (column: string, value: unknown) => compareWith(column, value, (difference) => difference >= 0),
      lte: (column: string, value: unknown) => compareWith(column, value, (difference) => difference <= 0),
      lt: (column: string, value: unknown) => compareWith(column, value, (difference) => difference < 0),
      or: (terms: string) => where((row) => orTerms(terms).some((all) => all.every((term) => holdsTerm(row, term)))),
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
      overrideTypes: () => chain,
      single: async () => one(run()),
      maybeSingle: async () => one(run()),
      // biome-ignore lint/suspicious/noThenProperty: a PostgREST query runs when it is awaited.
      then: (resolve: (answer: Answer) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return chain;
  };

  /** A column a test left out of its rows is never the same. */
  const isSame = (a: unknown, b: unknown) => a !== undefined && a === b;
  const findDuplicate = (table: TableName, row: TestRow, self?: TestRow): Answer | null => {
    const duplicate = (UNIQUE[table] ?? []).some(
      ({ columns, counts = () => true }) =>
        counts(row) &&
        (tables[table] ?? []).some((other) => other !== self && counts(other) && columns.every((column) => isSame(row[column], other[column]))),
    );
    return duplicate ? { data: null, count: 0, error: { code: "23505", message: "duplicate key value violates unique constraint" } } : null;
  };

  const insertRow = (table: TableName, values: TestRow): Answer => {
    const rows = (tables[table] ??= []);
    const row = { id: `${table}-${rows.length + 1}`, created_at: new Date().toISOString(), ...stamp(table), ...DEFAULTS[table], ...values };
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

  const linkedAmong = (ids: string[]) =>
    (tables.discord_viewer_links ?? []).map((link) => String(link.discord_user_id)).filter((id) => ids.includes(id));

  const client = {
    from: (table: TableName) => query(() => tables[table] ?? [], table),
    rpc: (name: string, args: TestRow = {}) => {
      calls.push({ name, args });
      if (name === "active_discord_servers") return query(() => activeServers(args.p_feature), null);
      const data = name === "linked_discord_users" ? linkedAmong(args.p_discord_user_ids as string[]) : (answers[name] ?? null);
      if (Array.isArray(data) && name !== "linked_discord_users") return query(() => data, null);
      return Object.assign(Promise.resolve({ data, error: null }), { single: async () => ({ data, error: null }) });
    },
  } as unknown as SupabaseClient<Database>;
  return { client, tables, calls };
}
