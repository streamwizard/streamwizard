import { closeSync, constants, fchmodSync, openSync, writeSync } from "fs";
import { parseArgs } from "util";
import { supabase } from "@repo/supabase";
import { hashPluginToken, newPluginToken } from "@/modules/obs-plugin/token";

// LOCAL ONLY (SWIRL-219). Makes a home plugin instance for a user of the
// LOCAL Supabase and gives out its plugin token once, so the ingest and the
// OBS plugin can be tested before the device-code login (SWIRL-220) and the
// cloud token route (SWIRL-221) exist. It stops, before it reads or writes
// anything, unless SUPABASE_URL is plain http on localhost / 127.0.0.1 / ::1
// and NODE_ENV is development.
//
// From apps/rest-api, with the local rest-api's env file:
//
//   bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts create --user swirl46-a
//   bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts create --user swirl46-a --out /path/to/token-file
//   bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts list --user swirl46-a
//   bun --env-file=.env.swirl-local src/dev/local-plugin-token.ts revoke --instance <instance id>
//
// create: the token goes to stdout (alone, one line) or, with --out, into a
// 0600 file (what SWL_PLUGIN_TOKEN_FILE wants); everything else goes to
// stderr. The token is not stored anywhere else: only its SHA-256 is in the
// database. --user is public.users.name, or an e-mail address.
// revoke: what the website's "revoke" will do: the token gets 401 from then
// on and its open sessions are revoked.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Why this env is not the local Supabase, or null when it is. */
export function notLocalReason(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV !== "development") return `NODE_ENV is ${env.NODE_ENV ?? "not set"}, not development`;
  const raw = env.SUPABASE_URL;
  if (!raw) return "SUPABASE_URL is not set";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "SUPABASE_URL is not a URL";
  }
  if (url.protocol !== "http:") return "SUPABASE_URL is not plain http (the local Supabase is)";
  if (!LOCAL_HOSTS.has(url.hostname)) return "SUPABASE_URL is not on localhost / 127.0.0.1 / ::1";
  if (url.username || url.password) return "SUPABASE_URL carries credentials";
  if (!env.SUPABASE_SECRET_KEY) return "SUPABASE_SECRET_KEY is not set";
  return null;
}

const log = (message: string) => console.error(`[local-plugin-token] ${message}`);

function die(message: string): never {
  log(`FAIL: ${message}`);
  process.exit(1);
}

async function findUser(user: string): Promise<{ id: string; name: string }> {
  const column = user.includes("@") ? "email" : "name";
  const { data, error } = await supabase.from("users").select("id, name").eq(column, user).limit(2);
  if (error) die(`could not read users (${error.code})`);
  if (data.length !== 1) die(`${data.length === 0 ? "no" : "more than one"} local user with that ${column}`);
  return data[0]!;
}

async function create(user: string, name: string, out: string | undefined): Promise<void> {
  const owner = await findUser(user);
  const token = newPluginToken();
  const { data, error } = await supabase
    .from("obs_plugin_instances")
    .insert({ user_id: owner.id, kind: "home", name, token_hash: hashPluginToken(token) })
    .select("id")
    .single();
  if (error) die(`could not make the instance (${error.code})`);
  log(`instance ${data.id} ("${name}", home) for ${owner.name}`);
  if (out) {
    // 0600 from the start, and never through a symbolic link.
    const fd = openSync(out, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
      fchmodSync(fd, 0o600);
      writeSync(fd, `${token}\n`);
    } finally {
      closeSync(fd);
    }
    log(`token written to ${out} (0600); it is shown nowhere else`);
  } else {
    log("token on stdout, once; it is stored nowhere");
    process.stdout.write(`${token}\n`);
  }
}

async function list(user: string): Promise<void> {
  const owner = await findUser(user);
  const { data, error } = await supabase
    .from("obs_plugin_instances")
    .select("id, kind, name, created_at, last_used_at, revoked_at")
    .eq("user_id", owner.id)
    .order("created_at", { ascending: true });
  if (error) die(`could not read the instances (${error.code})`);
  for (const row of data) {
    const state = row.revoked_at ? `revoked ${row.revoked_at}` : "active";
    console.log(`${row.id}  ${row.kind}  "${row.name}"  created ${row.created_at}  last used ${row.last_used_at ?? "never"}  ${state}`);
  }
  log(`${data.length} instance(s) for ${owner.name}`);
}

async function revoke(instanceId: string): Promise<void> {
  const { data, error } = await supabase.rpc("revoke_obs_plugin_instance", { p_instance_id: instanceId });
  if (error) die(`could not revoke (${error.code})`);
  if (!data) die("no such instance");
  log(`instance ${instanceId} revoked: its token gets 401, its open sessions are revoked`);
}

async function main(): Promise<void> {
  const reason = notLocalReason(process.env);
  if (reason) die(`${reason}. This script only talks to the local Supabase.`);

  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      user: { type: "string" },
      name: { type: "string", default: "Local test OBS" },
      out: { type: "string" },
      instance: { type: "string" },
    },
  });
  const command = positionals[0];
  if (command === "create" && values.user) return create(values.user, values.name, values.out);
  if (command === "list" && values.user) return list(values.user);
  if (command === "revoke" && values.instance) return revoke(values.instance);
  die("usage: create --user <name|email> [--name <instance name>] [--out <file>] | list --user <name|email> | revoke --instance <id>");
}

if (import.meta.main) await main();
