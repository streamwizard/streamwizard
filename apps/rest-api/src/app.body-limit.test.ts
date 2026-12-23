import { afterAll, beforeAll, describe, expect, it, setSystemTime } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import { connect } from "node:net";
import { LARGER_BODIES, MAX_BODY_BYTES } from "@/middleware/security/body-limit";
import { ingestSessionStatsSchema } from "@/modules/ingest-nodes/schemas";

/** Bodies on their way into the whole app, on a real server. */

const SECRET = "test-webhook-secret";
const TOO_LARGE = 2 * 1024 * 1024;
const TWITCH = "/webhooks/twitch/eventsub";
const NODE_CLAIM = "/api/obs-nodes/claim";
const NODE_STATS = "/api/ingest-nodes/session-stats";

/** What the env schema asks for. Nothing listens on these addresses. */
const NOWHERE = "http://127.0.0.1:9";
const ENV = {
  NODE_ENV: "development",
  TWITCH_WEBHOOK_SECRET: SECRET,
  SUPABASE_URL: NOWHERE,
  STREAMWIZARD_API_URL: NOWHERE,
  OBS_S3_ENDPOINT: NOWHERE,
  ...Object.fromEntries(
    [
      "SUPABASE_PUBLIC_KEY",
      "SUPABASE_SECRET_KEY",
      "TOKEN_ENCRYPTION_KEY",
      "TWITCH_CLIENT_ID",
      "TWITCH_CLIENT_SECRET",
      "OBS_S3_ACCESS_KEY",
      "OBS_S3_BUCKET",
      "OBS_S3_REGION",
      "OBS_S3_SECRET_KEY",
      "TAILSCALE_OAUTH_CLIENT_ID",
      "TAILSCALE_OAUTH_CLIENT_SECRET",
    ].map((name) => [name, "test"]),
  ),
};

let app: Bun.Subprocess<"ignore", "pipe", "inherit">;
let url: URL;

beforeAll(async () => {
  setSystemTime(); // the real clock: another test file may leave a frozen one
  app = Bun.spawn([process.execPath, `${import.meta.dir}/app.fixture.ts`], {
    cwd: `${import.meta.dir}/..`,
    env: { PATH: process.env.PATH, ...ENV },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = app.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let output = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    output += part.value;
    const line = /listening on (\S+)\n/.exec(output);
    if (line) {
      url = new URL(line[1]!);
      return;
    }
  }
  throw new Error(`The app didn't start:\n${output}`);
}, 30_000);

afterAll(() => {
  app.kill();
});

const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
  fetch(new URL(path, url), { method: "POST", body, headers });

/** Sends the start of a request, never the end, and returns the first line of the answer. */
function answerTo(head: string, firstPart: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(`${head}\r\n\r\n`);
      socket.write(firstPart);
    });
    socket.on("error", reject);
    socket.once("data", (data) => {
      socket.destroy();
      resolve(data.toString().split("\r\n")[0]!);
    });
  });
}

/** A signed notification of about `size` bytes. */
function notification(size: number): [string, Record<string, string>] {
  const body = JSON.stringify({
    subscription: { id: "sub-1", type: "stream.online", version: "1", status: "enabled", condition: {} },
    event: { broadcaster_user_id: "123", padding: "x".repeat(size) },
  });
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  return [
    body,
    {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": `sha256=${createHmac("sha256", SECRET).update(id + timestamp + body).digest("hex")}`,
      "Twitch-Eventsub-Message-Type": "notification",
    },
  ];
}

describe("request bodies", () => {
  for (const path of [TWITCH, NODE_CLAIM]) {
    it(`${path}: a body of 2 MB is a 413`, async () => {
      const res = await post(path, "x".repeat(TOO_LARGE));
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "Payload too large" });
    });

    it(`${path}: the 413 comes before the body is in`, async () => {
      const head = `POST ${path} HTTP/1.1\r\nHost: rest-api.test`;
      // One that says its size, after the first kilobyte.
      expect(await answerTo(`${head}\r\nContent-Length: ${TOO_LARGE}`, Buffer.alloc(1024, "x"))).toContain("413");
      // One that doesn't, once it is over the limit.
      const chunk = Buffer.concat([Buffer.from(`${(MAX_BODY_BYTES + 1).toString(16)}\r\n`), Buffer.alloc(MAX_BODY_BYTES + 1, "x"), Buffer.from("\r\n")]);
      expect(await answerTo(`${head}\r\nTransfer-Encoding: chunked`, chunk)).toContain("413");
    });
  }

  it("an ingest node's full batch of stats passes, a larger body doesn't", async () => {
    const row = {
      session_id: randomUUID(),
      protocol: "srtla",
      recorded_at: "2026-01-01T00:00:00.123456789Z",
      kbps: 12345.678901234567,
      mbps_recv_rate: 12.345678901234567,
      mbps_bandwidth: 123.45678901234567,
      rtt_ms: 123.45678901234567,
      pkt_recv_loss: 1234567,
      pkt_recv_drop: 1234567,
      pkt_recv_retrans: 1234567,
      pkt_recv_loss_total: 123456789,
      byte_recv_total: 1234567890123,
    };
    const body = { rows: Array.from({ length: 5000 }, () => row) };
    expect(ingestSessionStatsSchema.safeParse(body).success).toBe(true);
    // It gets as far as the check of the node's key.
    expect((await post(NODE_STATS, JSON.stringify(body))).status).toBe(401);
    expect((await post(NODE_STATS, "x".repeat(LARGER_BODIES[NODE_STATS]! + 1))).status).toBe(413);
  });

  it("a normal Twitch event still arrives, also a large one", async () => {
    expect((await post(TWITCH, ...notification(0))).status).toBe(204);
    expect((await post(TWITCH, ...notification(100 * 1024))).status).toBe(204);
  });

  it("a normal claim still reaches its own check", async () => {
    const res = await post(NODE_CLAIM, JSON.stringify({ token: "" }));
    expect(res.status).toBe(400);
  });
});
