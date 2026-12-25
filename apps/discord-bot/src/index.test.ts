import { describe, expect, test } from "bun:test";

// The whole program, started like the container does. The addresses go nowhere,
// so it never reaches Discord or a database.

const ENV = {
  PATH: process.env.PATH ?? "",
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_SECRET_KEY: "test",
  DISCORD_BOT_TOKEN: "test",
  DISCORD_CLIENT_ID: "test",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
  DISCORD_BOT_INTERNAL_PORT: "1",
};

async function start(env: Record<string, string>): Promise<{ code: number; output: string }> {
  const bot = Bun.spawn([process.execPath, "--no-env-file", `${import.meta.dir}/index.ts`], { env: { ...ENV, ...env }, stdout: "pipe", stderr: "pipe" });
  const output = (await Promise.all([new Response(bot.stdout).text(), new Response(bot.stderr).text()])).join("");
  return { code: await bot.exited, output };
}

describe("starting in production", () => {
  test("without DISCORD_GUILD_ID it stops before it does anything", async () => {
    const { code, output } = await start({ NODE_ENV: "production" });
    expect(code).toBe(1);
    expect(output).toContain("DISCORD_GUILD_ID is not set");
    expect(output).not.toContain("Loaded");
  }, 30_000);
});
