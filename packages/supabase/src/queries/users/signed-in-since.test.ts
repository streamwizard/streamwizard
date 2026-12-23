import { beforeEach, describe, expect, test } from "bun:test";
import { hasSignedInSince } from "./signed-in-since";

const BEFORE = "2026-09-20T11:00:00.000Z";
const SINCE = new Date("2026-09-20T12:00:00.000Z");
const AFTER = "2026-09-20T12:03:00.000Z";

type User = { last_sign_in_at?: string; identities?: { provider: string; last_sign_in_at?: string }[] };

let user: User | null;
let authError: { status: number } | null;
let integration: { created_at: string } | null;
let integrationError: Error | null;

const client = {
  auth: { admin: { getUserById: async () => ({ data: { user }, error: authError }) } },
  from(table: string) {
    expect(table).toBe("integrations_twitch");
    return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: integration, error: integrationError }) }) }) };
  },
} as never;

beforeEach(() => {
  user = { last_sign_in_at: BEFORE, identities: [{ provider: "twitch", last_sign_in_at: BEFORE }] };
  authError = null;
  integration = { created_at: BEFORE };
  integrationError = null;
});

describe("hasSignedInSince", () => {
  test("is false when everything is older", async () => {
    expect(await hasSignedInSince(client, "u1", SINCE)).toBe(false);
  });

  test("is true after a newer sign-in", async () => {
    user = { ...user, last_sign_in_at: AFTER };
    expect(await hasSignedInSince(client, "u1", SINCE)).toBe(true);
  });

  test("is true once Twitch confirmed a newer sign-in, before the session exists", async () => {
    user = { ...user, identities: [{ provider: "twitch", last_sign_in_at: AFTER }] };
    expect(await hasSignedInSince(client, "u1", SINCE)).toBe(true);
  });

  test("is true when the Twitch row was made again", async () => {
    integration = { created_at: AFTER };
    expect(await hasSignedInSince(client, "u1", SINCE)).toBe(true);
  });

  test("is false for a user who is gone", async () => {
    user = null;
    authError = { status: 404 };
    integration = null;
    expect(await hasSignedInSince(client, "u1", SINCE)).toBe(false);
  });

  test("throws when either read fails", async () => {
    authError = { status: 500 };
    await expect(hasSignedInSince(client, "u1", SINCE)).rejects.toMatchObject({ status: 500 });
    authError = null;
    integrationError = new Error("db down");
    await expect(hasSignedInSince(client, "u1", SINCE)).rejects.toThrow("db down");
  });
});
