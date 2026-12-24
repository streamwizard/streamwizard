import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { DiscordMessageBody } from "@repo/discord-api";

// Sending one claimed post, for alerts, clips and recaps.

const reported = mock((_error: unknown, _context: string) => {});
mock.module("@/env", () => ({ env: { DISCORD_GUILD_ID: "900" } }));
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const { isPostingPaused, postGivenUp, resetPostingPauses, sendClaimedPost } = await import("./posting");

const NOW = Date.parse("2027-03-01T12:00:00.000Z");
const POST = { guildId: "1", feature: "clips", channelId: "c1", subjectId: "rule", rowId: ["rule", "clip"] } as const;
const MESSAGE: DiscordMessageBody = { content: "Hi", allowed_mentions: { parse: [] } };

const realFetch = globalThis.fetch;
let answer: () => Response;
let sent: { channel: string; nonce: string; enforce_nonce: boolean }[];
let row: string[];
let open: { feature: string; subject_id: string; code: string }[];
let written: string[];

beforeEach(() => {
  setSystemTime(new Date(NOW));
  process.env.DISCORD_BOT_TOKEN = "token";
  resetPostingPauses();
  reported.mockClear();
  [sent, row, open, written] = [[], [], [], []];
  answer = () => Response.json({ id: "m1" });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ channel: url.split("/").at(-2), ...JSON.parse(String(init.body)) });
    return answer();
  }) as unknown as typeof fetch;
  spyOn(problemQueries, "listProblems").mockImplementation(async () => open as never);
  spyOn(problemQueries, "reportProblem").mockImplementation(async (_, { guildId, feature, subjectId, code }) => {
    written.push(`${guildId} ${feature} ${subjectId} ${code}`);
  });
  spyOn(problemQueries, "clearProblems").mockImplementation(async (_, { guildId, feature, subjectId, code }) => {
    written.push(`cleared ${guildId} ${feature} ${subjectId} ${code}`);
  });
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const send = (post: Parameters<typeof sendClaimedPost>[0] = POST) =>
  sendClaimedPost(post, MESSAGE, {
    sent: async (id) => row.push(`sent ${id}`),
    retryAt: async (at) => row.push(`again in ${(at.getTime() - NOW) / 1000}s`),
    failed: async () => row.push("failed"),
  });
const refusal = (status: number, code: number) => () => Response.json({ message: "Refused", code }, { status });

describe("a post", () => {
  it("has the same nonce every time it is tried, and another one than any other post", async () => {
    await send();
    await send();
    await send({ ...POST, rowId: ["rule", "other"] });
    await send({ ...POST, feature: "alerts" });
    const nonces = sent.map((message) => message.nonce);
    expect(nonces[0]).toBe(nonces[1]);
    expect(new Set(nonces).size).toBe(3);
    expect(sent.every((message) => message.enforce_nonce)).toBe(true);
    expect(row[0]).toBe("sent m1");
  });

  it("clears what kept its own posts out, and nothing else", async () => {
    const problem = (values: Partial<(typeof open)[number]>) => ({ feature: "clips", subject_id: "rule", code: "not_sent", ...values });
    open = [problem({}), problem({ code: "folder_gone" }), problem({ subject_id: "other" }), problem({ feature: "alerts" })];
    expect(await send()).toBe("sent");
    expect(written).toEqual(["cleared 1 clips rule not_sent"]);
  });

  it("never goes to StreamWizard's own server", async () => {
    await expect(send({ ...POST, guildId: "900" })).rejects.toThrow("StreamWizard's own");
    expect(sent).toEqual([]);
  });
});

describe("no usable answer", () => {
  const cases = [
    ["Discord is down", () => new Response("", { status: 502 }), "again in 15s"],
    ["our token isn't accepted", refusal(401, 0), "again in 15s"],
    ["a rate limit", () => Response.json({ retry_after: 40.5 }, { status: 429 }), "again in 40.5s"],
    ["a very short rate limit", () => Response.json({ retry_after: 0 }, { status: 429 }), "again in 1s"],
  ] as const;
  for (const [what, response, expected] of cases) {
    it(`is tried again later, without a problem on the dashboard: ${what}`, async () => {
      answer = response;
      expect(await send()).toBe("later");
      expect(row).toEqual([expected]);
      expect(written).toEqual([]);
      expect(isPostingPaused(POST)).toBe(false);
    });
  }

  it("is a problem once it is given up, but not when that was long ago", async () => {
    await postGivenUp(POST, new Date(NOW - 3 * 60_000).toISOString());
    await postGivenUp({ ...POST, guildId: "2" }, new Date(NOW - 24 * 3_600_000).toISOString());
    expect(written).toEqual(["1 clips rule not_sent"]);
  });
});

describe("a refusal", () => {
  for (const [status, code, problem] of [
    [403, 50013, "missing_permission"],
    [403, 50001, "missing_permission"],
    [404, 10003, "channel_gone"],
  ] as const) {
    it(`closes the row, says why, and leaves only that channel alone for 15 minutes (${code})`, async () => {
      answer = refusal(status, code);
      expect(await send()).toBe("failed");
      expect(written).toEqual([`1 clips rule ${problem}`]);
      expect(isPostingPaused({ ...POST, channelId: "c2" })).toBe(false);

      answer = () => Response.json({ id: "m2" });
      setSystemTime(new Date(NOW + 14 * 60_000));
      expect(await send({ ...POST, rowId: ["rule", "next"] })).toBe("failed");
      expect(sent).toHaveLength(1);
      setSystemTime(new Date(NOW + 15 * 60_000));
      expect(await send({ ...POST, rowId: ["rule", "last"] })).toBe("sent");
      expect(row).toEqual(["failed", "failed", "sent m2"]);
      expect(reported).not.toHaveBeenCalled();
    });
  }

  it("replaces the reason before it, so the dashboard shows what is wrong now", async () => {
    const about = (code: string) => ({ feature: "clips", subject_id: "rule", code });
    open = [about("missing_permission"), about("not_sent"), about("folder_gone")];
    answer = refusal(404, 10003);
    await send();
    expect(written).toEqual(["1 clips rule channel_gone", "cleared 1 clips rule missing_permission", "cleared 1 clips rule not_sent"]);
  });

  it("stays on the dashboard when Discord doesn't answer after that", async () => {
    open = [{ feature: "clips", subject_id: "rule", code: "missing_permission" }];
    await postGivenUp(POST, new Date(NOW).toISOString());
    expect(written).toEqual(["1 clips rule not_sent"]);
  });

  it("of the message itself is reported to us, and doesn't stop the next post", async () => {
    answer = refusal(400, 50035);
    expect(await send()).toBe("failed");
    expect(written).toEqual(["1 clips rule message_refused"]);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(isPostingPaused(POST)).toBe(false);
  });
});

it("passes on a fault of the database, so the row stays claimed for the next try", async () => {
  const failing = sendClaimedPost(POST, MESSAGE, {
    sent: async () => {
      throw new Error("database down");
    },
    retryAt: async () => {},
    failed: async () => {},
  });
  await expect(failing).rejects.toThrow("database down");
  expect(written).toEqual([]);
});
