import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { FIXTURE_ENV, NOWHERE } from "@/app.fixture-env";

/** rest-api as it starts, in its own process, without a single optional setting. */

const SECRET = "s".repeat(40);
let restApi: Bun.Subprocess<"ignore", "pipe", "inherit">;
let log = "";
let url = "";

beforeAll(async () => {
  // A port that was free a moment ago: the env schema doesn't take 0.
  const taken = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = taken.port;
  await taken.stop(true);
  url = `http://127.0.0.1:${port}`;
  restApi = Bun.spawn([process.execPath, "--no-env-file", "--preload", "./src/sentry.ts", "src/index.ts"], {
    cwd: `${import.meta.dir}/..`,
    env: {
      PATH: process.env.PATH,
      ...FIXTURE_ENV,
      PORT: String(port),
      REST_API_INTERNAL_SECRET: SECRET,
      POSTHOG_PROJECT_ID: "7",
      // Whatever a job tries to reach outside stops here.
      HTTPS_PROXY: NOWHERE,
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = restApi.stdout.pipeThrough(new TextDecoderStream()).getReader();
  for (let part = await output.read(); !part.done; part = await output.read()) {
    log += part.value;
    if (log.includes("[metrics]")) return;
  }
  throw new Error(`rest-api stopped: ${log}`);
  // A start takes longer when CI is busy.
}, 30_000);
afterAll(() => restApi.kill("SIGKILL"));

describe("the background jobs at the start", () => {
  it("says in one line about each job that it is off, and what it needs", () => {
    const off = log.split("\n").filter((line) => line.includes("] off: "));
    expect(off).toEqual([
      "[discord-live-role] off: needs DISCORD_BOT_TOKEN, DISCORD_GUILD_ID",
      "[discord-live-posts] off: needs DISCORD_BOT_TOKEN, DISCORD_GUILD_ID",
      "[discord-alerts] off: needs DISCORD_BOT_TOKEN",
      "[discord-alert-posts] off: needs DISCORD_BOT_TOKEN",
      "[discord-alert-names] off: needs DISCORD_BOT_TOKEN",
      "[discord-clips] off: needs DISCORD_BOT_TOKEN",
      "[discord-clip-views] off: needs DISCORD_BOT_TOKEN",
      "[discord-recaps] off: needs DISCORD_BOT_TOKEN",
      "[discord-server-live-roles] off: needs DISCORD_BOT_TOKEN",
      "[discord-viewer-checks] off: needs DISCORD_BOT_TOKEN",
      "[discord-role-grants] off: needs DISCORD_BOT_TOKEN",
      "[discord-role-checks] off: needs DISCORD_BOT_TOKEN",
      "[discord-schedule] off: needs DISCORD_BOT_TOKEN",
      "[discord-stats] off: needs DISCORD_BOT_TOKEN",
      "[discord-clean-up] off: needs DISCORD_BOT_TOKEN",
      "[backup-poller] off: needs PBS_URL, PBS_NAMESPACE, PBS_TOKEN_ID, PBS_TOKEN_SECRET",
      "[asset-reconciler] off: needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET",
      "[cms-unfinished-uploads] off: needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET",
      "[cms-replaced-files] off: needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET",
      "[discord-ticket-files] off: needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET",
      "[cms-content-stats] off: needs POSTHOG_READ_API_KEY",
      "[obs-storage-sweeper] off: needs OBS_STORAGE_SWEEP_ENABLED=true",
      "[banned-accounts] off: needs BANNED_ACCOUNT_DELETION_ENABLED=true",
      "[inactive-accounts] off: needs INACTIVE_ACCOUNT_DELETION_ENABLED=true, POSTHOG_MESSAGING_API_KEY",
      "[twitch-disconnects] off: needs POSTHOG_MESSAGING_API_KEY",
      "[analytics-retention] off: needs POSTHOG_DELETE_API_KEY",
      "[app-subscriptions] off: needs STREAMWIZARD_API_URL=https://...",
      "[channel-subscriptions] off: needs STREAMWIZARD_API_URL=https://..., TWITCH_CONDUIT_ID",
      "[social-stats] off: needs YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN",
    ]);
    expect(log).toContain("[plan-changes] active");
    expect(log).toContain("[pending-online] active");
  });

  it("tells web-admin the same, and nobody else", async () => {
    const ask = (token: string) => fetch(`${url}/internal/jobs`, { headers: { authorization: `Bearer ${token}` } });
    const { jobs } = (await (await ask(SECRET)).json()) as { jobs: { name: string; on: boolean; needs: string[] }[] };
    expect(jobs).toContainEqual({ name: "analytics-retention", on: false, needs: ["POSTHOG_DELETE_API_KEY"] });
    expect(jobs).toContainEqual({ name: "plan-changes", on: true, needs: [] });
    expect(jobs.filter((job) => !job.on)).toHaveLength(29);
    expect((await ask("something else")).status).toBe(401);
  });
});
