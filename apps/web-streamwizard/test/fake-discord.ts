import { spyOn } from "bun:test";

export interface DiscordCall {
  method: string;
  path: string;
  form: URLSearchParams;
  /** What was sent as JSON. Null for anything else. */
  json: unknown;
  authorization: string | null;
}

type Reply = Response | Error;
/** By "METHOD /path". A missing one is a request nobody expected. */
type Replies = Record<string, (call: DiscordCall) => Reply>;

/** Answers every fetch as Discord would, and remembers what was asked, in order. */
export function fakeDiscord() {
  const calls: DiscordCall[] = [];
  let replies: Replies = {};
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    if (url.origin !== "https://discord.com") throw new Error(`a request to ${url.origin}`);
    const call = {
      method,
      path: url.pathname.replace(/^\/api(\/v10)?/, ""),
      form: new URLSearchParams(typeof init?.body === "string" || init?.body instanceof URLSearchParams ? init.body : ""),
      json: typeof init?.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    calls.push(call);
    const reply = replies[`${method} ${call.path}`]?.(call);
    if (!reply) throw new Error(`nobody expected ${method} ${call.path}`);
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch);

  return {
    calls,
    asked: () => calls.map(({ method, path }) => `${method} ${path}`),
    answer: (next: Replies) => {
      calls.length = 0;
      replies = next;
    },
    /** Changes a few answers and keeps the rest. */
    but: (changed: Replies) => {
      replies = { ...replies, ...changed };
    },
    restore: () => spy.mockRestore(),
  };
}
