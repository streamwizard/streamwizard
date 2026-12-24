import type { exportUserData } from "./data-export";

// The client the data-export tests hand to exportUserData.

export type Row = Record<string, unknown>;
type Read = { table: string; columns: string; owner: [string, unknown]; order: string[] };

/** Answers each table's pages from memory and records how it was read. */
export function fakeClient(tables: Record<string, Row[]>, discordUserId: string | null = null, user: Row | null = null) {
  const reads: Read[] = [];
  const from = (table: string) => {
    const read: Read = { table, columns: "", owner: ["", null], order: [] };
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
      order(column: string) {
        read.order.push(column);
        return chain;
      },
      range: async (first: number, last: number) => {
        reads.push(read);
        return { data: (tables[table] ?? []).slice(first, last + 1), error: null };
      },
      single: async () => ({ data: { name: "Streamer" }, error: null }),
      // Only the Discord link is read this way.
      maybeSingle: async () => ({ data: discordUserId ? { discord_user_id: discordUserId } : null, error: null }),
    };
    return chain;
  };
  const auth = { admin: { getUserById: async () => ({ data: { user }, error: null }) } };
  return { client: { from, auth } as unknown as Parameters<typeof exportUserData>[0], reads };
}
