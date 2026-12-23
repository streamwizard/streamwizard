import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { notFound, redirect } from "next/navigation";

const realSentry = { ...(await import("@repo/sentry")) };
const reported: unknown[] = [];
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reported.push(error) }));

const { answerOr } = await import("./answer-or");

afterAll(() => {
  mock.module("@repo/sentry", () => realSentry);
});
beforeEach(() => {
  reported.length = 0;
});

type Saved = { data: { version: number } | null; error: string | null };
const unanswered: Saved = { data: null, error: "Your edits are still here." };
const failing = (error: unknown) => answerOr<Saved>(Promise.reject(error), unanswered);

test("hands back what the action answered", async () => {
  const saved: Saved = { data: { version: 3 }, error: null };
  expect(await answerOr(Promise.resolve(saved), unanswered)).toBe(saved);
});

test.each([
  new TypeError("Failed to fetch"),
  new TypeError("NetworkError when attempting to fetch resource."),
  new TypeError("Load failed"),
  new Error("An unexpected response was received from the server."),
  new UnrecognizedActionError("x"),
])("a request that fails (%s) becomes an ordinary error, and isn't reported", async (error) => {
  expect(await failing(error)).toBe(unanswered);
  expect(reported).toEqual([]);
});

test("anything else also becomes an ordinary error, and is reported", async () => {
  const error = new Error("undefined is not a function");
  expect(await failing(error)).toBe(unanswered);
  expect(reported).toEqual([error]);
});

test("a redirect and a not found still reach Next.js", async () => {
  await expect(answerOr<Saved>((async () => redirect("/login"))(), unanswered)).rejects.toThrow("NEXT_REDIRECT");
  await expect(answerOr<Saved>((async () => notFound())(), unanswered)).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
});
