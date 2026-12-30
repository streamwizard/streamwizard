// Only for tests: an in-memory PostgREST behind the real Supabase client and
// the real query functions, so a test sees which rows a flow leaves behind.
// fake-bot.ts puts it in place of the network.

export type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

/** Database functions that only read. Every other one counts as a write. */
const READING_FUNCTIONS = new Set(["active_discord_servers", "discord_limits_for_user", "linked_discord_users"]);

/** Every table, by name. Tests put rows in and read them back. */
export const tables: Record<string, Row[]> = {};
/** What a database function answers, by name. Left out: null. */
export const functions: Record<string, (args: Row) => unknown> = {};
/** Every insert, update, delete and function call that isn't a read, in order: "insert discord_tickets". A platform event is "log ticket.closed". */
export const writes: string[] = [];
/** Every table and function that was asked for something, in order. */
export const reads: string[] = [];
/** Set to make the database fail: called with the table or function name. */
export const outage: { of: ((name: string) => boolean) | null } = { of: null };

let nextId = 0;

export function resetDatabase(): void {
  for (const name of Object.keys(tables)) delete tables[name];
  for (const name of Object.keys(functions)) delete functions[name];
  writes.length = 0;
  reads.length = 0;
  outage.of = null;
}

export const rowsOf = (table: string): Row[] => (tables[table] ??= []);

const OPERATORS: Record<string, (actual: unknown, wanted: string) => boolean> = {
  eq: (actual, wanted) => actual != null && String(actual) === wanted,
  neq: (actual, wanted) => actual != null && String(actual) !== wanted,
  is: (actual, wanted) => String(actual ?? null) === wanted,
  in: (actual, wanted) => wanted.slice(1, -1).split(",").map((value) => value.replace(/^"|"$/g, "")).includes(String(actual)),
  gt: (actual, wanted) => actual != null && String(actual) > wanted,
  gte: (actual, wanted) => actual != null && String(actual) >= wanted,
  lt: (actual, wanted) => actual != null && String(actual) < wanted,
  ilike: (actual, wanted) => actual != null && String(actual).toLowerCase().includes(wanted.replace(/^%|%$/g, "").replace(/\\(.)/g, "$1").toLowerCase()),
  lte: (actual, wanted) => actual != null && String(actual) <= wanted,
};

function filterOf(column: string, condition: string): Filter {
  const [operator = "", ...rest] = condition.split(".");
  if (operator === "not") {
    const inner = filterOf(column, rest.join("."));
    return (row) => !inner(row);
  }
  const holds = OPERATORS[operator];
  if (!holds) throw new Error(`The fake database doesn't know the filter ${column}=${condition}`);
  const [relation = "", field] = column.split(".");
  const read = (row: Row) => (field === undefined ? row[column] : (row[relation] as Row | undefined)?.[field]);
  return (row) => holds(read(row), rest.join("."));
}

// The last one is about what is embedded, so it leaves no row out: withTrigger answers it.
const NOT_FILTERS = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "or", "workflow.answering.definition"]);

/** Rows of a server belong together, a workflow's trigger names its workflow, and a viewer in a server their link. */
function belongsTo(table: string, other: Row, row: Row): boolean {
  if (table === "workflows") return other.id === row.workflow_id;
  if (table === "discord_viewer_links") return other.discord_user_id === row.discord_user_id;
  if (table === "discord_invite_links" && other.code !== row.code) return false;
  return other.guild_id === row.guild_id;
}

/** A workflow with what starts it and whether it answers a command (`answers` in its row), or null when there is none. */
const withTrigger = (workflow: Row | undefined): Row | null =>
  workflow ? { ...workflow, workflow_triggers: rowsOf("workflow_triggers").find((trigger) => trigger.workflow_id === workflow.id) ?? null, answering: workflow.answers ? { version: 1 } : null } : null;

function selectRows(source: Row[], query: URLSearchParams): Row[] {
  const embeds = [...(query.get("select") ?? "").matchAll(/(\w+)!inner\(/g)].map((match) => match[1]!);
  const named = [...(query.get("select") ?? "").matchAll(/(\w+):(\w+)\(/g)].map(([, alias, table]) => [alias!, table!] as const);
  const embedded = source
    .map((row): Row => ({ ...row, ...Object.fromEntries(named.map(([alias, table]) => [alias, withTrigger(rowsOf(table).find((other) => belongsTo(table, other, row)))])), ...Object.fromEntries(embeds.map((name) => [name, rowsOf(name).find((other) => belongsTo(name, other, row))])) }))
    .filter((row) => embeds.every((name) => row[name]));
  const filters = [...query].filter(([key]) => !NOT_FILTERS.has(key)).map(([key, value]) => filterOf(key, value));
  const matched = embedded.filter((row) => filters.every((matches) => matches(row)));
  const offset = Number(query.get("offset") ?? 0);
  return matched.slice(offset, offset + Number(query.get("limit") ?? 1000));
}

/** The servers that may start things, as the real function decides it for the rows the tests use. */
const activeServers = (feature: unknown): Row[] =>
  rowsOf("discord_servers").filter((server) => {
    const settings = rowsOf("discord_server_settings").find((row) => row.guild_id === server.guild_id);
    if (server.removed_at || server.access_lost_at || !server.has_plan) return false;
    return feature === undefined || settings?.[`${String(feature)}_enabled`] === true;
  });

function callFunction(name: string, args: Row, query: URLSearchParams): unknown {
  if (functions[name]) return functions[name](args) ?? null;
  if (name === "active_discord_servers") return selectRows(activeServers(args.p_feature), query);
  if (name === "discord_limits_for_user") return { max_servers: 3 };
  if (name === "linked_discord_users") return rowsOf("discord_viewer_links").map((row) => row.discord_user_id).filter((id) => (args.p_discord_user_ids as unknown[]).includes(id));
  return null;
}

function write(method: string, table: string, body: unknown, query: URLSearchParams): Row[] {
  const rows = rowsOf(table);
  if (method === "POST") {
    const keys = query.get("on_conflict")?.split(",");
    return [body].flat().map((values) => {
      const existing = keys && rows.find((row) => keys.every((key) => row[key] === (values as Row)[key]));
      if (existing) return Object.assign(existing, values);
      const row = { id: `${table}-${++nextId}`, created_at: new Date().toISOString(), ...(values as Row) };
      rows.push(row);
      return row;
    });
  }
  const filters = [...query].filter(([key]) => !NOT_FILTERS.has(key)).map(([key, value]) => filterOf(key, value));
  const matched = rows.filter((row) => filters.every((matches) => matches(row)));
  if (method === "PATCH") for (const row of matched) Object.assign(row, body);
  if (method === "DELETE") tables[table] = rows.filter((row) => !matched.includes(row));
  return matched;
}

const WRITE_NAMES: Record<string, string> = { POST: "insert", PATCH: "update", DELETE: "delete" };

/** Answers one request of the Supabase client. */
export function answerDatabase(url: URL, method: string, headers: Headers, body: unknown): Response {
  const [resource = "", functionName] = url.pathname.replace("/rest/v1/", "").split("/");
  const isFunction = resource === "rpc" && functionName !== undefined;
  const name = isFunction ? functionName : resource;
  const isRead = isFunction ? READING_FUNCTIONS.has(name) : method === "GET" || method === "HEAD";
  if (isRead) reads.push(name);
  else if (name === "emit_platform_event") writes.push(`log ${String((body as Row).p_event_type)}`);
  else writes.push(`${isFunction ? "call" : WRITE_NAMES[method]} ${name}`);
  // Not one of the statuses the client tries again.
  if (outage.of?.(name)) return Response.json({ code: "XX000", message: `${name} is away` }, { status: 500 });

  const answer = isFunction
    ? callFunction(name, (body ?? {}) as Row, url.searchParams)
    : isRead
      ? selectRows(rowsOf(name), url.searchParams)
      : write(method, name, body, url.searchParams);
  const count = Array.isArray(answer) ? answer.length : 0;
  const range = { "Content-Range": `0-${Math.max(count - 1, 0)}/${count}` };
  if (method === "HEAD") return new Response(null, { headers: range });
  if (!headers.get("Accept")?.includes("vnd.pgrst.object") || !Array.isArray(answer)) return Response.json(answer, { headers: range });
  if (answer.length !== 1) return Response.json({ code: "PGRST116", details: `The result contains ${answer.length} rows`, message: "" }, { status: 406 });
  return Response.json(answer[0], { headers: range });
}
