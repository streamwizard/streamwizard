import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { redirect } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

const realSonner = { ...(await import("sonner")) };
const shown: string[] = [];
mock.module("sonner", () => ({
  ...realSonner,
  toast: { ...realSonner.toast, error: (text: string) => shown.push(text) },
}));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { guardRequest, requestOrFail, REQUEST_FAILURE_MESSAGES } = await import("./guard-request");

beforeEach(() => {
  shown.length = 0;
  reported.mockClear();
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
});

const failing = (error: unknown, lostAnswer?: string) => guardRequest(() => Promise.reject(error), lostAnswer);

test("hands back what the action answered, errors included", async () => {
  const answer = { success: false, error: "Not found" };
  expect(await guardRequest(async () => answer)).toBe(answer);
  expect(shown).toEqual([]);
});

test.each([
  new TypeError("Failed to fetch"),
  new TypeError("NetworkError when attempting to fetch resource."),
  new TypeError("Load failed"),
  new Error("An unexpected response was received from the server."),
])("no answer (%s): resolves to null, says so and doesn't report it", async (error) => {
  expect(await failing(error)).toBeNull();
  expect(shown).toEqual([REQUEST_FAILURE_MESSAGES.unreachable]);
  expect(reported).not.toHaveBeenCalled();
});

test("the call site's own advice replaces the general one", async () => {
  expect(await failing(new TypeError("Failed to fetch"), "Save again.")).toBeNull();
  expect(shown).toEqual(["Save again."]);
});

test("an action the server no longer knows asks for a reload, whatever the call site advises", async () => {
  expect(await failing(new UnrecognizedActionError("x"), "Save again.")).toBeNull();
  expect(shown).toEqual([REQUEST_FAILURE_MESSAGES["new-version"]]);
});

test("anything else is reported, without showing its message", async () => {
  const error = new Error("undefined is not a function");
  expect(await failing(error)).toBeNull();
  expect(reported).toHaveBeenCalledWith(error, "actions.request");
  expect(shown).toEqual([REQUEST_FAILURE_MESSAGES.unknown]);
});

test("requestOrFail hands the message to the caller instead of showing it", async () => {
  const answer = await requestOrFail(
    () => Promise.reject(new TypeError("Failed to fetch")),
    (error) => ({ data: null, error }),
    "Couldn't load that.",
  );
  expect(answer).toEqual({ data: null, error: "Couldn't load that." });
  expect(shown).toEqual([]);
});

test("a redirect still reaches Next.js", async () => {
  await expect(guardRequest(async () => redirect("/login"))).rejects.toThrow("NEXT_REDIRECT");
  expect(shown).toEqual([]);
});
