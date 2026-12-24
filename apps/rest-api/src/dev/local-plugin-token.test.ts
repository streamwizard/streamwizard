import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { notLocalReason } from "@/dev/local-plugin-token";
import { hashPluginToken } from "@/modules/obs-plugin/token";

const LOCAL = { NODE_ENV: "development", SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SECRET_KEY: "local-key" };

describe("only the local Supabase", () => {
  it("is on localhost, 127.0.0.1 or ::1", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      expect(notLocalReason({ ...LOCAL, SUPABASE_URL: `http://${host}:54321` })).toBeNull();
    }
  });

  it.each([
    undefined,
    "",
    "not a url",
    "https://abcdefghijklmnop.supabase.co",
    "http://abcdefghijklmnop.supabase.co",
    "https://127.0.0.1:54321",
    "http://127.0.0.1.example.test:54321",
    "http://localhost.example.test:54321",
    "http://localhost@example.test:54321",
    "http://user:pass@127.0.0.1:54321",
    "http://192.0.2.10:54321",
    "http://host.docker.internal:54321",
    "http://0.0.0.0:54321",
  ])("isn't at %p", (url) => {
    expect(notLocalReason({ ...LOCAL, SUPABASE_URL: url })).toStartWith("SUPABASE_URL");
  });

  it("needs NODE_ENV development and a service key", () => {
    for (const NODE_ENV of [undefined, "production", "staging"]) {
      expect(notLocalReason({ ...LOCAL, NODE_ENV })).toStartWith("NODE_ENV");
    }
    expect(notLocalReason({ ...LOCAL, SUPABASE_SECRET_KEY: undefined })).toStartWith("SUPABASE_SECRET_KEY");
  });
});

// The script as it is run, against a PostgREST with one user and one instance.
describe("the commands", () => {
  const INSTANCE = "1a570000-0000-4000-8000-0000000000a1";
  let api: ReturnType<typeof Bun.serve>;
  let requests: { path: string; body: Record<string, unknown> | null }[];
  let folder: string;

  beforeEach(() => {
    setSystemTime();
    requests = [];
    folder = mkdtempSync(join(tmpdir(), "local-plugin-token-"));
    api = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const { pathname, searchParams } = new URL(req.url);
        const body = req.method === "POST" ? ((await req.json()) as Record<string, unknown>) : null;
        requests.push({ path: pathname.replace("/rest/v1/", ""), body });
        if (pathname.endsWith("/users")) {
          return Response.json(
            searchParams.get("name") === "eq.streamer_a" ? [{ id: "user-a", name: "streamer_a" }] : [],
          );
        }
        if (pathname.endsWith("/revoke_obs_plugin_instance")) return Response.json(body?.p_instance_id === INSTANCE);
        if (req.method === "POST") return Response.json({ id: INSTANCE }, { status: 201 });
        return Response.json([
          {
            id: INSTANCE,
            kind: "home",
            name: "Studio PC",
            created_at: "2026-11-26",
            last_used_at: null,
            revoked_at: null,
          },
        ]);
      },
    });
  });
  afterEach(() => {
    void api.stop(true);
    rmSync(folder, { recursive: true });
  });

  async function run(
    args: string[],
    env: Record<string, string> = {},
  ): Promise<{ code: number; out: string; err: string }> {
    const script = Bun.spawn([process.execPath, `${import.meta.dir}/local-plugin-token.ts`, ...args], {
      cwd: folder,
      env: { PATH: process.env.PATH, ...LOCAL, SUPABASE_URL: `http://127.0.0.1:${api.port}`, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(script.stdout).text(),
      new Response(script.stderr).text(),
      script.exited,
    ]);
    return { code, out, err };
  }

  it("stops before it reads or writes anything when the settings aren't local", async () => {
    const { code, out, err } = await run(["create", "--user", "streamer_a"], { NODE_ENV: "production" });
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain(
      "FAIL: NODE_ENV is production, not development. This script only talks to the local Supabase.",
    );
    expect(requests).toEqual([]);
  });

  it("create: the token alone on stdout, its hash in the database, the instance id where rig.sh reads it", async () => {
    const { code, out, err } = await run(["create", "--user", "streamer_a", "--name", "rig 1 OBS"]);
    expect(code).toBe(0);
    expect(out).toMatch(/^swlp_[A-Za-z0-9_-]{43}\n$/);
    const token_hash = hashPluginToken(out.trim());
    expect(requests[1]).toEqual({
      path: "obs_plugin_instances",
      body: { user_id: "user-a", kind: "home", name: "rig 1 OBS", token_hash },
    });
    // scripts/dev/rig.sh, token_create
    expect(/^.*instance ([0-9a-f-]{36}) \(.*$/m.exec(err)?.[1]).toBe(INSTANCE);
    expect(err).not.toContain("swlp_");
  });

  it("create --out: the token only in a file that its owner can read, never through a link", async () => {
    const file = join(folder, "token");
    writeFileSync(file, "an older token", { mode: 0o644 });
    const { code, out, err } = await run(["create", "--user", "streamer_a", "--out", file]);
    expect(code).toBe(0);
    expect(out + err).not.toContain("swlp_");
    expect(readFileSync(file, "utf8")).toMatch(/^swlp_[A-Za-z0-9_-]{43}\n$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const link = join(folder, "link");
    symlinkSync(file, link);
    const before = readFileSync(file, "utf8");
    expect((await run(["create", "--user", "streamer_a", "--out", link])).code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("list and revoke; an unknown user, instance or command fails", async () => {
    expect((await run(["list", "--user", "streamer_a"])).out).toContain(`${INSTANCE}  home  "Studio PC"`);
    expect((await run(["revoke", "--instance", INSTANCE])).code).toBe(0);
    // scripts/dev/rig.sh, token_revoke
    const gone = await run(["revoke", "--instance", "1a570000-0000-4000-8000-0000000000ff"]);
    expect([gone.code, gone.err.includes("no such instance")]).toEqual([1, true]);
    const nobody = await run(["create", "--user", "nobody"]);
    expect([nobody.code, nobody.err.includes("no local user called nobody")]).toEqual([1, true]);
    expect((await run(["create"])).err).toContain("usage: create --user");
  });
});
