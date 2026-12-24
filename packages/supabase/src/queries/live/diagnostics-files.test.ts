import { describe, expect, it } from "bun:test";
import { deleteLiveDiagnosticsFilesOfUser, listLiveDiagnosticsFiles } from "./diagnostics-files";

// The bucket walk (<user>/<ref>/<file>) against a fake storage client that
// pages like Supabase's list(): at most `limit` entries from `offset`.

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

function fakeClient(paths: string[]) {
  const store = new Set(paths);
  const listCalls: { prefix: string; offset: number }[] = [];
  const removed: string[][] = [];
  const client = {
    storage: {
      from: (bucket: string) => {
        expect(bucket).toBe("live-diagnostics");
        return {
          list: async (prefix: string, { limit, offset }: { limit: number; offset: number }) => {
            listCalls.push({ prefix, offset });
            const depth = prefix === "" ? 0 : prefix.split("/").length;
            const children = new Map<string, string>();
            for (const path of store) {
              const parts = path.split("/");
              if (parts.slice(0, depth).join("/") !== prefix || parts.length <= depth) continue;
              children.set(parts[depth]!, parts.length === depth + 1 ? "2026-12-18T10:00:00Z" : "");
            }
            const entries = [...children.entries()].sort().map(([name, created_at]) => ({ name, created_at: created_at || null }));
            return { data: entries.slice(offset, offset + limit), error: null };
          },
          remove: async (batch: string[]) => {
            removed.push(batch);
            for (const path of batch) store.delete(path);
            return { data: [], error: null };
          },
        };
      },
    },
  };
  return { client: client as never, store, listCalls, removed };
}

describe("listLiveDiagnosticsFiles", () => {
  it("walks users, refs and files, with the file's time", async () => {
    const { client } = fakeClient([`${U1}/SWD-AAAA-AAAA/info.txt.gz`, `${U1}/SWD-AAAA-AAAA/crash.txt.gz`, `${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    const objects = await listLiveDiagnosticsFiles(client);
    expect(objects.map((o) => o.path).sort()).toEqual(
      [`${U1}/SWD-AAAA-AAAA/crash.txt.gz`, `${U1}/SWD-AAAA-AAAA/info.txt.gz`, `${U2}/SWD-BBBB-BBBB/info.txt.gz`].sort(),
    );
    expect(objects.every((o) => o.createdAt === Date.parse("2026-12-18T10:00:00Z"))).toBe(true);
  });

  it("only one user's folder when given a user", async () => {
    const { client, listCalls } = fakeClient([`${U1}/SWD-AAAA-AAAA/info.txt.gz`, `${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    expect((await listLiveDiagnosticsFiles(client, U2)).map((o) => o.path)).toEqual([`${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    expect(listCalls.some((c) => c.prefix === "" || c.prefix.startsWith(U1))).toBe(false);
  });

  it("pages past 1000 entries in a folder", async () => {
    const refs = Array.from({ length: 2500 }, (_, i) => `${U1}/SWD-${String(i).padStart(4, "0")}-AAAA/info.txt.gz`);
    const { client, listCalls } = fakeClient(refs);
    expect(await listLiveDiagnosticsFiles(client, U1)).toHaveLength(2500);
    expect(listCalls.filter((c) => c.prefix === U1).map((c) => c.offset)).toEqual([0, 1000, 2000]);
  });
});

describe("deleteLiveDiagnosticsFilesOfUser", () => {
  it("removes every file of the user, in batches of 1000, and nobody else's", async () => {
    const mine = Array.from({ length: 1200 }, (_, i) => `${U1}/SWD-${String(i).padStart(4, "0")}-AAAA/info.txt.gz`);
    const { client, store, removed } = fakeClient([...mine, `${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    await deleteLiveDiagnosticsFilesOfUser(client, U1);
    expect([...store]).toEqual([`${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    expect(removed.map((b) => b.length)).toEqual([1000, 200]);
  });

  it("does not call remove when the user has nothing", async () => {
    const { client, removed } = fakeClient([`${U2}/SWD-BBBB-BBBB/info.txt.gz`]);
    await deleteLiveDiagnosticsFilesOfUser(client, U1);
    expect(removed).toEqual([]);
  });

  it("throws when storage can't list or remove", async () => {
    const failing = (step: "list" | "remove") => {
      const { client } = fakeClient([`${U1}/SWD-AAAA-AAAA/info.txt.gz`]);
      const { from } = (client as { storage: { from: (bucket: string) => object } }).storage;
      const broken = async () => ({ data: null, error: new Error("storage is down") });
      return { storage: { from: (bucket: string) => ({ ...from(bucket), [step]: broken }) } } as never;
    };
    await expect(deleteLiveDiagnosticsFilesOfUser(failing("list"), U1)).rejects.toThrow("storage is down");
    await expect(deleteLiveDiagnosticsFilesOfUser(failing("remove"), U1)).rejects.toThrow("storage is down");
  });
});
