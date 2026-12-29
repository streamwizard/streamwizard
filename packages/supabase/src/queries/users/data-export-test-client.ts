import type { exportUserData } from "./data-export";

// The client the data-export tests hand to exportUserData.

export type Row = Record<string, unknown>;
type Read = { table: string; columns: string; owner: [string, unknown]; only: [string, string, unknown][]; order: string[] };

/**
 * One page the way Postgres gives it: rows that the order doesn't tell apart
 * come in any order, and another one for the next page.
 */
function page(rows: Row[], order: string[], first: number, last: number): Row[] {
  const stored = first === 0 ? [...rows] : [...rows].reverse();
  const compare = (a: unknown, b: unknown) => (a === b ? 0 : (a as string) < (b as string) ? -1 : 1);
  return stored
    .sort((a, b) => order.reduce((result, column) => result || compare(a[column], b[column]), 0))
    .slice(first, last + 1);
}

/**
 * Answers each table's pages from memory and records how it was read.
 * `discordUserIds` are the user's Discord accounts, as the database knows them.
 */
export function fakeClient(tables: Record<string, Row[]>, discordUserIds: string[] = [], user: Row | null = null) {
  const reads: Read[] = [];
  const calls: { name: string; args: Row }[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: "", owner: ["", null], only: [], order: [] };
    const chain = {
      select(columns: string) {
        read.columns = columns;
        return chain;
      },
      eq(column: string, value: unknown) {
        read.owner = [column, value];
        return chain;
      },
      in(column: string, values: unknown[]) {
        read.owner = [column, values];
        return chain;
      },
      filter(column: string, operator: string, value: unknown) {
        read.only.push([column, operator, value]);
        return chain;
      },
      order(column: string) {
        read.order.push(column);
        return chain;
      },
      range: async (first: number, last: number) => {
        reads.push(read);
        return { data: page(tables[table] ?? [], read.order, first, last), error: null };
      },
      single: async () => ({ data: { name: "Streamer" }, error: null }),
    };
    return chain;
  };
  const rpc = async (name: string, args: Row) => {
    calls.push({ name, args });
    return { data: discordUserIds, error: null };
  };
  const auth = { admin: { getUserById: async () => ({ data: { user }, error: null }) } };
  return { client: { from, rpc, auth } as unknown as Parameters<typeof exportUserData>[0], reads, calls };
}
