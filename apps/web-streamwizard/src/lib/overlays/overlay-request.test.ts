import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { redirect } from "next/navigation";

const shown: string[] = [];
const realSonner = { ...(await import("sonner")) };
mock.module("sonner", () => ({ ...realSonner, toast: { error: (text: string) => shown.push(text) } }));
const reported = spyOn(await import("@repo/sentry"), "reportError").mockImplementation(() => {});

const { requestOverlay } = await import("./overlay-request");

beforeEach(() => {
  shown.length = 0;
  reported.mockClear();
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
});

test("hands back what the action answered, errors included", async () => {
  const answer = { data: null, error: "Not found" };
  expect(await requestOverlay(async () => answer)).toBe(answer);
  expect(shown).toEqual([]);
});

test.each([
  ["no connection", new TypeError("Failed to fetch"), 0],
  ["anything else", new Error("An unexpected response was received from the server."), 1],
])("a request without an answer resolves to null with one message (%s)", async (_why, error, reports) => {
  expect(await requestOverlay(() => Promise.reject(error))).toBeNull();
  expect(shown).toHaveLength(1);
  expect(shown[0]).toContain("Check your connection");
  expect(reported).toHaveBeenCalledTimes(reports);
});

test("a redirect still reaches Next.js", async () => {
  await expect(requestOverlay(async () => redirect("/login"))).rejects.toThrow("NEXT_REDIRECT");
  expect(shown).toEqual([]);
});
