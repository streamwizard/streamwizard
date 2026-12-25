import { closeSync, constants, fchmodSync, openSync, writeSync } from "fs";
import { parseArgs } from "util";
import { supabase } from "@repo/supabase";
import {
  createHomePluginInstance,
  listPluginInstancesOfUser,
  revokePluginInstance,
} from "@repo/supabase/queries/obs-plugin/home-instances";
import { findUsersByNameOrEmail } from "@repo/supabase/queries/users/find-user";
import { hashPluginToken, newPluginToken } from "@/modules/obs-plugin/token";

// Plugin tokens for testing the OBS plugin and the ingest on your own machine.
// Only for the local Supabase: with any other settings it stops before it
// reads or writes anything (notLocalReason).
//
// From apps/rest-api, with the settings in .env.swirl-local:
//
//   bun run local-plugin-token create --user <name or email> [--name <OBS name>] [--out <file>]
//   bun run local-plugin-token list --user <name or email>
//   bun run local-plugin-token revoke --instance <instance id>
//
// create: the token goes to stdout, alone on one line, or with --out into a
// file that only you can read (what the plugin's SWL_PLUGIN_TOKEN_FILE wants).
// Everything else goes to stderr; scripts/dev/rig.sh reads the instance id
// there. The database only gets the token's hash.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Why these settings aren't the local Supabase's, or null when they are.
 * Reads process.env itself: `env` makes "development" of a missing NODE_ENV.
 */
export function notLocalReason(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV !== "development") return `NODE_ENV is ${env.NODE_ENV ?? "not set"}, not development`;
  if (!env.SUPABASE_URL) return "SUPABASE_URL is not set";
  const url = URL.parse(env.SUPABASE_URL);
  if (!url) return "SUPABASE_URL is not a URL";
  if (url.protocol !== "http:") return "SUPABASE_URL is not plain http, as the local Supabase is";
  if (!LOCAL_HOSTS.has(url.hostname)) return "SUPABASE_URL is not on localhost, 127.0.0.1 or ::1";
  if (url.username || url.password) return "SUPABASE_URL has a user name or password in it";
  if (!env.SUPABASE_SECRET_KEY) return "SUPABASE_SECRET_KEY is not set";
  return null;
}

const USAGE =
  "usage: create --user <name or email> [--name <OBS name>] [--out <file>] | list --user <name or email> | revoke --instance <id>";

const log = (message: string) => console.error(`[local-plugin-token] ${message}`);

async function findUser(nameOrEmail: string): Promise<{ id: string; name: string }> {
  const users = await findUsersByNameOrEmail(supabase, nameOrEmail);
  if (users.length !== 1)
    throw new Error(`${users.length === 0 ? "no" : "more than one"} local user called ${nameOrEmail}`);
  return users[0]!;
}

/** Only the owner can read the file, from the moment it exists, and it is never written through a symbolic link. */
function writeTokenFile(path: string, token: string): void {
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = constants;
  const file = openSync(path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600);
  try {
    fchmodSync(file, 0o600);
    writeSync(file, `${token}\n`);
  } finally {
    closeSync(file);
  }
}

async function create(user: string, name: string, out: string | undefined): Promise<void> {
  const owner = await findUser(user);
  const token = newPluginToken();
  const id = await createHomePluginInstance(supabase, { userId: owner.id, name, tokenHash: hashPluginToken(token) });
  log(`instance ${id} ("${name}", home) for ${owner.name}`);
  if (out) {
    writeTokenFile(out, token);
    log(`token written to ${out} (0600); it is shown nowhere else`);
  } else {
    log("token on stdout, once; it is stored nowhere");
    process.stdout.write(`${token}\n`);
  }
}

async function list(user: string): Promise<void> {
  const owner = await findUser(user);
  const instances = await listPluginInstancesOfUser(supabase, owner.id);
  for (const { id, kind, name, created_at, last_used_at, revoked_at } of instances) {
    const state = revoked_at ? `revoked ${revoked_at}` : "active";
    console.log(`${id}  ${kind}  "${name}"  created ${created_at}  last used ${last_used_at ?? "never"}  ${state}`);
  }
  log(`${instances.length} instance(s) for ${owner.name}`);
}

async function revoke(instanceId: string): Promise<void> {
  if (!(await revokePluginInstance(supabase, instanceId))) throw new Error("no such instance");
  log(`instance ${instanceId} revoked: its token gets 401, its open sessions are revoked`);
}

async function main(): Promise<void> {
  const reason = notLocalReason(process.env);
  if (reason) throw new Error(`${reason}. This script only talks to the local Supabase.`);

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      user: { type: "string" },
      name: { type: "string", default: "Local test OBS" },
      out: { type: "string" },
      instance: { type: "string" },
    },
  });
  const [command] = positionals;
  if (command === "create" && values.user) return create(values.user, values.name, values.out);
  if (command === "list" && values.user) return list(values.user);
  if (command === "revoke" && values.instance) return revoke(values.instance);
  throw new Error(USAGE);
}

if (import.meta.main) {
  await main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String((err as { message?: unknown }).message)}`);
    process.exit(1);
  });
}
