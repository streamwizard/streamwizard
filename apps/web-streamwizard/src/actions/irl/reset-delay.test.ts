import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import axios, { AxiosError } from "axios";
import * as actionError from "@/lib/action-error";
import * as auth from "@/lib/auth";
import { resetIngestDelay } from "./reset-delay";

const signedIn = spyOn(auth, "tryAuthContext");
const post = spyOn(axios, "post");
const report = spyOn(actionError, "reportActionError");
const count = spyOn(actionError, "countActionError");
afterAll(() => mock.restore());

const getSession = async () => ({ data: { session: { access_token: "session-token" } } });
/** What axios throws for an answer with this status, or for none. */
const failed = (status?: number, data?: unknown) =>
  new AxiosError("failed", undefined, undefined, undefined, status === undefined ? undefined : ({ status, data } as never));

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: "user-1" }, supabase: { auth: { getSession } } } as never);
  post.mockReset().mockResolvedValue({ data: { reset: 1 } });
  report.mockReset().mockReturnValue(undefined);
  count.mockReset().mockReturnValue(undefined);
});

test("asks rest-api as the signed-in user, and names no stream", async () => {
  expect(await resetIngestDelay()).toEqual({ error: null });
  const [url, body, config] = post.mock.calls[0]!;
  expect(url).toEndWith("/api/live/ingest-sessions/reset-latency");
  expect(body).toBeNull();
  expect(config?.headers).toEqual({ Authorization: "Bearer session-token" });
});

test.each([
  [404, "no_session", "No stream is coming in right now."],
  [429, undefined, "Too many resets. Try again in a minute."],
  [503, "unreachable", "Couldn't reset the delay. Try again?"],
])("a %i (%s) is told in words and not reported", async (status, code, error) => {
  post.mockRejectedValue(failed(status, { code }));
  expect(await resetIngestDelay()).toEqual({ error });
  expect(count).toHaveBeenCalledTimes(1);
  expect(report).not.toHaveBeenCalled();
});

test("a 404 of a rest-api without this route is reported, and says nothing about the stream", async () => {
  post.mockRejectedValue(failed(404, "404 Not Found"));
  expect((await resetIngestDelay()).error).toBe("Couldn't reset the delay. Try again?");
  expect(report).toHaveBeenCalledTimes(1);
});

test("no answer at all is reported", async () => {
  post.mockRejectedValue(failed());
  expect((await resetIngestDelay()).error).toBe("Couldn't reset the delay. Try again?");
  expect(report).toHaveBeenCalledTimes(1);
});

test("a signed-out caller reaches nothing", async () => {
  signedIn.mockResolvedValue(null);
  expect((await resetIngestDelay()).error).toBe("Unauthorized");
  expect(post).not.toHaveBeenCalled();
});
