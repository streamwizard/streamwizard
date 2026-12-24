import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { redirect } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

const realSonner = { ...(await import("sonner")) };
const realSentry = { ...(await import("@repo/sentry")) };
const shown: string[] = [];
const reported: unknown[] = [];
mock.module("sonner", () => ({ ...realSonner, toast: { ...realSonner.toast, error: (text: string) => shown.push(text) } }));
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: (error: unknown) => void reported.push(error) }));

const { guardRequest } = await import("./guard-request");
const { NO_ANSWER_MESSAGE, REQUEST_FAILURE_MESSAGES } = await import("./request-failure");
const { SIGN_IN_PROBLEMS } = await import("@/lib/auth/sign-in-problem");

afterAll(() => {
  mock.module("sonner", () => realSonner);
  mock.module("@repo/sentry", () => realSentry);
});

beforeEach(() => {
  shown.length = 0;
  reported.length = 0;
});

const failing = (error: unknown) => guardRequest(() => Promise.reject(error));

describe("guardRequest", () => {
  test("hands back what the action returned and says nothing", async () => {
    expect(await guardRequest(async () => ({ error: null }))).toEqual({ error: null });
    expect(shown).toEqual([]);
  });

  test.each(["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"])(
    "no answer (%s): says so and doesn't report it",
    async (message) => {
      expect(await failing(new TypeError(message))).toBeNull();
      expect(shown).toEqual([REQUEST_FAILURE_MESSAGES.unreachable]);
      expect(reported).toEqual([]);
    },
  );

  test("an action the server doesn't know asks for a reload", async () => {
    expect(await failing(new UnrecognizedActionError("x"))).toBeNull();
    expect(shown).toEqual([REQUEST_FAILURE_MESSAGES["new-version"]]);
  });

  test("a refused sign-in says so in its own words and isn't reported", async () => {
    for (const { message } of Object.values(SIGN_IN_PROBLEMS)) {
      shown.length = 0;
      expect(await failing(new Error(message))).toBeNull();
      expect(shown).toEqual([message]);
    }
    expect(reported).toEqual([]);
  });

  test("anything else is reported, without showing its message", async () => {
    const error = new Error("undefined is not a function");
    expect(await failing(error)).toBeNull();
    expect(reported).toEqual([error]);
    expect(shown).toEqual([REQUEST_FAILURE_MESSAGES.unknown]);
  });

  test("with a limit, a request that never answers ends with a message", async () => {
    expect(await guardRequest(() => new Promise(() => {}), 5)).toBeNull();
    expect(shown).toEqual([NO_ANSWER_MESSAGE]);
    expect(reported).toEqual([]);
  });

  test("an answer within the limit comes through", async () => {
    expect(await guardRequest(async () => "done", 1000)).toBe("done");
    expect(shown).toEqual([]);
  });

  test("a redirect still reaches Next.js", async () => {
    await expect(guardRequest(async () => redirect("/login"))).rejects.toThrow("NEXT_REDIRECT");
    expect(shown).toEqual([]);
  });
});
