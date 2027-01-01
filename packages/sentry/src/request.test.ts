import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as Sentry from "@sentry/core";
import { getSentryOptions } from "./index";

// A real Sentry client that sends to a server on this machine, with a request
// that carries every kind of credential our services get.
const HEADERS = {
  authorization: "Bearer AUTHORIZATION",
  cookie: "sb-project-auth-token=COOKIE; theme=THEMECOOKIE",
  "x-proxmox-webhook-token": "WEBHOOK",
  "x-node-token": "NODE",
  "cf-access-jwt-assertion": "ACCESS",
  "x-custom": "CUSTOM",
  "user-agent": "Browser/1",
};
const SECRETS = /AUTHORIZATION|COOKIE|WEBHOOK|NODE|ACCESS|CUSTOM|QUERY|OAUTH/;

const PERSONAL = /TWITCHID|BODY|192\.0\.2\.1|someone|my-scene/;
const OVERLAY = "starting-soon-a1b2c3d4e5f6g7h8";

const received: string[] = [];
let receiver: ReturnType<typeof Bun.serve>;
let client: Sentry.ServerRuntimeClient;

beforeAll(() => {
  receiver = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      received.push(JSON.stringify([...request.headers]), await request.text());
      return Response.json({});
    },
  });
  const appEnv = process.env.APP_ENV;
  process.env.APP_ENV = "staging";
  try {
    client = new Sentry.ServerRuntimeClient({
      ...getSentryOptions({ dsn: `http://key@127.0.0.1:${receiver.port}/1`, service: "rest-api" }),
      integrations: [Sentry.requestDataIntegration()],
      stackParser: () => [],
      transport: (options) =>
        Sentry.createTransport(options, async ({ body }) => {
          const answer = await fetch(options.url, { method: "POST", body: body as string });
          return { statusCode: answer.status };
        }),
    });
  } finally {
    if (appEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = appEnv;
  }
  client.init();
});

afterAll(() => receiver.stop(true));

/** Sends one event about the request above and returns what the server got. */
async function send(event: Sentry.Event): Promise<string> {
  received.length = 0;
  const scope = new Sentry.Scope();
  scope.setSDKProcessingMetadata({
    normalizedRequest: {
      method: "POST",
      url: "https://api.example.com/webhooks/proxmox?token=QUERY",
      query_string: "token=QUERY",
      headers: HEADERS,
      cookies: { "sb-project-auth-token": "COOKIE" },
    },
  });
  client.captureEvent(event, undefined, scope);
  await client.flush(1000);
  return received.join("\n");
}

describe("a request in Sentry", () => {
  it("sends an error without a cookie, an authorization header or a webhook token", async () => {
    const got = await send({ message: "backup webhook failed" });
    expect(got).toContain("backup webhook failed");
    expect(got).toContain("https://api.example.com/webhooks/proxmox");
    expect(got).toContain("Browser/1");
    expect(got).not.toMatch(SECRETS);
  });

  it("sends the account id of a user, and nothing else about the person", async () => {
    const id = "3f1c2b9e-5a77-4d0e-9a51-0c6b8d2f4e11";
    const user = { id, email: "someone@example.com", username: "someone", ip_address: "192.0.2.1" };
    const got = await send({ message: "clip sync failed", user });
    expect(got).toContain(`"user":{"id":"${id}"}`);
    expect(got).not.toMatch(/someone|192\.0\.2\.1/);
    expect(await send({ message: "clip sync failed", user: { id: "123456789" } })).not.toContain("123456789");
  });

  it("sends a trace with the route and the browser, and nothing else of the request", async () => {
    const data = {
      ...Sentry.httpHeadersToSpanAttributes(HEADERS, true),
      ...Sentry.httpHeadersToSpanAttributes({ "set-cookie": "session=COOKIE" }, true, "response"),
      "http.request.header.x_proxmox_webhook_token": "WEBHOOK",
      "url.full": "https://example.com/auth/callback/twitch?code=OAUTH&state=OAUTH&page=2",
      "url.query": "token=QUERY&broadcaster_id=TWITCHID",
      "http.target": "/clips?broadcaster_id=TWITCHID",
      "http.request.body.data": '{"text":"BODY"}',
      "http.client_ip": "192.0.2.1",
      "client.address": "192.0.2.1",
      "net.peer.ip": "192.0.2.1",
      "network.peer.address": "192.0.2.1",
      "user.email": "someone@example.com",
      "lcp.url": "https://overlay.example.com/my-scene-a1b2c3",
      "user_agent.original": "Browser/1",
    };
    const got = await send({
      type: "transaction",
      transaction: "POST /webhooks/proxmox",
      start_timestamp: 1,
      timestamp: 2,
      contexts: { trace: { trace_id: "a".repeat(32), span_id: "b".repeat(16), data } },
      spans: [
        {
          trace_id: "a".repeat(32),
          span_id: "c".repeat(16),
          start_timestamp: 1,
          data: { ...data },
          description: "GET https://cdn.example.com/file?X-Amz-Signature=QUERY&subscriber_token=QUERY",
        },
      ],
    });
    expect(got).toContain('"type":"transaction"');
    expect(got).toContain('"url.full":"https://example.com/auth/callback/twitch"');
    expect(got).toContain('"http.target":"/clips"');
    expect(got).toContain('"description":"GET https://cdn.example.com/file"');
    expect(got).toContain("Browser/1");
    expect(got).not.toMatch(SECRETS);
    expect(got).not.toMatch(PERSONAL);
  });

  it("cleans a span the browser sends on its own", async () => {
    received.length = 0;
    const scope = new Sentry.Scope();
    scope.setClient(client);
    scope.setPropagationContext({ traceId: "a".repeat(32), sampled: true, sampleRand: 0 });
    Sentry.withScope(scope, () => {
      const span = Sentry.startInactiveSpan({
        name: `/${OVERLAY}?token=QUERY`,
        attributes: {
          // What the SDK says of a name that is an address. The header of the
          // envelope, which no hook sees, leaves such a name out.
          "sentry.source": "url",
          "url.full": `https://overlay.example.com/${OVERLAY}?x=QUERY`,
          "client.address": "192.0.2.1",
        },
        experimental: { standalone: true },
      });
      span.end();
    });
    await client.flush(1000);
    const got = received.join("\n");
    expect(got).toContain('"type":"span"');
    expect(got).toContain('"description":"/[overlay]"');
    expect(got).not.toMatch(SECRETS);
    expect(got).not.toMatch(PERSONAL);
    expect(got).not.toContain(OVERLAY);
  });

  it("empties a span it can't clean instead of sending it as it was", () => {
    const data = Object.defineProperty({}, "url.full", { get: () => { throw new Error("no access"); }, enumerable: true });
    const ids = { span_id: "b".repeat(16), trace_id: "a".repeat(32), start_timestamp: 1 };
    const out = client.getOptions().beforeSendSpan!({ ...ids, description: "GET /secret", data } as never);
    expect(out).toMatchObject({ ...ids, data: {} });
    expect(out).not.toHaveProperty("description");
  });

  it("takes an overlay's address out of an error, a log and a metric", async () => {
    const url = `https://overlay.example.com/${OVERLAY}`;
    expect(await send({ message: `failed on ${url}`, breadcrumbs: [{ data: { to: `/${OVERLAY}` } }] })).not.toContain(OVERLAY);
    const { beforeSendLog, beforeSendMetric } = client.getOptions();
    expect(JSON.stringify(beforeSendLog!({ level: "warn", message: url }))).not.toContain(OVERLAY);
    const metric = { name: "browser.web_vital.lcp", value: 1, type: "distribution" as const, attributes: { url } };
    expect(JSON.stringify(beforeSendMetric!(metric))).not.toContain(OVERLAY);
  });
});
