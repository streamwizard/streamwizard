import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

let received: string[] = [];
let limits: number[] = [];
let running: AbortController[] = [];

/** Lets the time of every running call pass, and the clock with it. */
function timePasses() {
  setSystemTime(new Date(Date.now() + Math.max(0, ...limits)));
  for (const limit of running.splice(0)) limit.abort(new DOMException("The operation timed out.", "TimeoutError"));
}

// A Supabase that takes a request and never answers it. What a test waits for
// happens once the request is there, so a slow machine can't change the order.
let onRequest = timePasses;
const silent = Bun.serve({
  port: 0,
  idleTimeout: 0,
  fetch: (request) => {
    received.push(`${request.method} ${new URL(request.url).pathname}`);
    onRequest();
    return new Promise<Response>(() => {});
  },
});
const url = `http://127.0.0.1:${silent.port}`;

const VARIABLES = {
  SUPABASE_URL: url,
  NEXT_PUBLIC_SUPABASE_URL: url,
  SUPABASE_SECRET_KEY: "service",
  SUPABASE_PUBLIC_KEY: "anon",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
};
const envBefore = Object.fromEntries(Object.keys(VARIABLES).map((name) => [name, process.env[name]]));

const realHeaders = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({ ...realHeaders, cookies: async () => ({ getAll: () => [], set: () => {} }) }));

const { limitedFetch, SUPABASE_TIMEOUT_MS } = await import("./limited-fetch");
const { createAnonClient } = await import("../anon");
const { createRequestClient } = await import("../request-client");
const { createAdminClient } = await import("../next/admin");
const { createBrowserClient } = await import("../next/client");
const { createClient, createRouteHandlerClient } = await import("../next/server");
const { refreshSession } = await import("../next/proxy");

beforeAll(() => {
  Object.assign(process.env, VARIABLES);
  spyOn(console, "error").mockImplementation(() => {});
});
beforeEach(() => {
  received = [];
  limits = [];
  running = [];
  onRequest = timePasses;
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const limit = new AbortController();
    limits.push(ms);
    running.push(limit);
    return limit.signal;
  });
});
afterEach(() => void setSystemTime());
afterAll(() => {
  mock.restore();
  mock.module("next/headers", () => realHeaders);
  silent.stop(true);
  for (const [name, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const request = () => new NextRequest("http://app.test/dashboard");
const clients: [string, () => Promise<SupabaseClient> | SupabaseClient][] = [
  // Its own copy of the module: the shared client may have been opened by another test file.
  ["service role in a service", () => import(`../index?port=${silent.port}`).then((module) => module.supabase)],
  ["service role in a Next app", createAdminClient],
  ["signed out", createAnonClient],
  ["browser", createBrowserClient],
  ["signed-in user in a Next app", createClient],
  ["signed-in user in a route handler", () => createRouteHandlerClient(request(), NextResponse.next())],
  ["signed-in user in a service", () => createRequestClient({ setCookie: () => {} })],
];

describe.each(clients)("%s", (_, open) => {
  test("a read that gets no answer ends with a clear error, after one try", async () => {
    const client = await open();
    const { data, error } = await client.from("users").select("id");
    expect(data).toBeNull();
    expect(error?.message).toBe("TimeoutError: Supabase gave no answer within 30 seconds");
    expect(limits).toEqual([SUPABASE_TIMEOUT_MS]);
    expect(received).toEqual(["GET /rest/v1/users"]);
  });
});

test("a write that gets no answer is sent once: it may have happened", async () => {
  const { error } = await createAdminClient().from("users").insert({ id: "1" } as never);
  expect(error?.message).toBe("TimeoutError: Supabase gave no answer within 30 seconds");
  expect(received).toEqual(["POST /rest/v1/users"]);
});

test("a session refresh that gets no answer is not repeated, and counts as an outage", async () => {
  const session = {
    access_token: `${btoa('{"alg":"HS256"}')}.${btoa('{"exp":1}')}.c2ln`,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 1,
    user: { id: "0c5e1c1a-6a0e-4b57-9a4e-2f3f8a0f6a11" },
  };
  const visit = request();
  visit.cookies.set("sb-127-auth-token", JSON.stringify(session));
  const { claims, authDown } = await refreshSession(visit);
  expect({ claims, authDown }).toEqual({ claims: null, authDown: true });
  expect(received).toEqual(["POST /auth/v1/token"]);
});

test("a file transfer has no limit", async () => {
  const stop = new AbortController();
  onRequest = () => stop.abort();
  const upload = limitedFetch(`${url}/storage/v1/object/clips/a.mp4`, { method: "POST", body: "video", signal: stop.signal });
  await expect(upload).rejects.toThrow();
  expect(limits).toEqual([]);
});

test("a caller that stops its own call sees its own reason", async () => {
  const stop = new AbortController();
  onRequest = () => stop.abort(new Error("the page is gone"));
  const call = limitedFetch(`${url}/rest/v1/users`, { signal: stop.signal });
  await expect(call).rejects.toThrow("the page is gone");
});

test("an answer that stops halfway ends too", async () => {
  const stuck = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch: () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode("[")) })),
  });
  try {
    const answer = await limitedFetch(`http://127.0.0.1:${stuck.port}/rest/v1/users`);
    timePasses();
    await expect(answer.text()).rejects.toThrow();
  } finally {
    stuck.stop(true);
  }
});
