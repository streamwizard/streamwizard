import { afterEach, beforeEach } from "bun:test";

export interface SeenRequest {
  method: string;
  /** Path and query, without the API's own address. */
  path: string;
  headers: Headers;
  body: unknown;
}

const API = "https://discord.com/api/v10";
const TOKEN = "bot-token-for-tests";

/** Stands in for Discord in one test file: gives the answers in order and keeps what was asked. */
export function fakeDiscord() {
  const realFetch = globalThis.fetch;
  const tokenBefore = process.env.DISCORD_BOT_TOKEN;
  const seen: SeenRequest[] = [];
  let answers: (() => Response)[] = [];

  beforeEach(() => {
    process.env.DISCORD_BOT_TOKEN = TOKEN;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (!url.startsWith(API)) throw new Error(`A request to somewhere else: ${url}`);
      seen.push({
        method: init.method ?? "GET",
        path: url.slice(API.length),
        headers: new Headers(init.headers),
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      const next = answers.shift();
      if (!next) throw new Error("No answer left for this request");
      return next();
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (tokenBefore === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = tokenBefore;
    seen.length = 0;
    answers = [];
  });

  return {
    token: TOKEN,
    realFetch,
    seen,
    /** The request made last. */
    last: (): SeenRequest => {
      const request = seen.at(-1);
      if (!request) throw new Error("Nothing was asked");
      return request;
    },
    answer: (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      answers.push(() => new Response(body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body), { status, headers }));
    },
    /** One of Discord's own refusals. */
    refuse: (status: number, code: number, message = "Refused") => {
      answers.push(() => Response.json({ message, code }, { status }));
    },
    breakDown: (error: Error) => {
      answers.push(() => {
        throw error;
      });
    },
  };
}
