import { afterAll, describe, expect, it, mock } from "bun:test";

// Stands in for Sentry and keeps what arrives.
const received: { headers: Record<string, string>; body: string }[] = [];
const sentry = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    received.push({ headers: Object.fromEntries(request.headers), body: await request.text() });
    return Response.json({ id: "event" });
  },
});
afterAll(() => sentry.stop(true));

const DSN = `http://key@127.0.0.1:${sentry.port}/42`;
const real = await import("@/lib/env");
mock.module("@/lib/env", () => ({ ...real, env: { ...real.env, NEXT_PUBLIC_SENTRY_DSN: DSN } }));
const { POST } = await import("./route");

function report(dsn: string) {
  const body = `${JSON.stringify({ event_id: "1", dsn })}\n{"type":"event"}\n{"message":"browser error"}\n`;
  return new Request("https://streamwizard.org/monitoring", {
    method: "POST",
    body,
    headers: {
      "content-length": String(body.length),
      cookie: "sb-project-auth-token=SESSION",
      authorization: "Basic KEY",
      "x-any-other": "OTHER",
    },
  });
}

describe("sentry tunnel", () => {
  it("passes the event on, without the request's cookies and headers", async () => {
    expect((await POST(report(DSN))).status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.body).toContain("browser error");
    expect(received[0]?.headers["content-type"]).toBe("application/x-sentry-envelope");
    expect(JSON.stringify(received[0]?.headers)).not.toMatch(/SESSION|KEY|OTHER/);
  });

  it("refuses an event for another Sentry project", async () => {
    received.length = 0;
    expect((await POST(report(DSN.replace("/42", "/43")))).status).toBe(403);
    expect(received).toHaveLength(0);
  });
});
