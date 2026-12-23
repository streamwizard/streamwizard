import { describe, expect, test } from "bun:test";

const BOT = `${import.meta.dir}/../..`;

/** Everything the bot needs but the ws-server key. Nothing listens on these addresses. */
const SETTINGS = {
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_SECRET_KEY: "test",
  TOKEN_ENCRYPTION_KEY: "test",
  TWITCH_CLIENT_ID: "test",
  TWITCH_CLIENT_SECRET: "test",
  TWITCH_WEBHOOK_SECRET: "test",
  TWITCH_CONDUIT_ID: "test",
  WS_SERVER_URL: "ws://127.0.0.1:9",
};

/** Runs the bot's code in a process of its own, with these settings and no others. */
async function run(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: BOT,
    env: { PATH: process.env.PATH, ...SETTINGS, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, output: output + errors };
}

const readSettings = ["-e", 'await import("./src/lib/env"); console.log("settings are fine")'];

describe("the bot without WS_SERVICE_SIGNING_JWK", () => {
  test("doesn't start in production, and names what is missing", async () => {
    const { code, output } = await run(["src/index.ts"], { NODE_ENV: "production" });
    expect(code).not.toBe(0);
    expect(output).toContain("WS_SERVICE_SIGNING_JWK");
    expect(output).toContain("is required in production");
  }, 20_000);

  test("starts on staging and on a developer's machine", async () => {
    const environments: Record<string, string>[] = [
      { NODE_ENV: "staging" },
      { NODE_ENV: "development" },
      { APP_ENV: "staging", NODE_ENV: "production" },
    ];
    for (const env of environments) {
      const { code, output } = await run(readSettings, env);
      expect({ code, output }).toEqual({ code: 0, output: "settings are fine\n" });
    }
  }, 20_000);
});
