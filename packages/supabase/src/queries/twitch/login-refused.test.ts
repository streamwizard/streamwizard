import { describe, expect, test } from "bun:test";
import { createTestClient, type TestRow } from "../../lib/test-client";
import { isTwitchLoginRefused, markTwitchLoginRefused } from "./login-refused";

const row = (over: TestRow = {}): TestRow => ({ twitch_user_id: "channel-1", refresh_token_ciphertext: "refused", login_refused_at: null, ...over });

/** What the rows hold after `refused` was marked for channel-1. */
async function marked(refused: string | null, ...rows: TestRow[]) {
  const tables = { integrations_twitch: rows };
  await markTwitchLoginRefused(createTestClient(tables), "channel-1", refused);
  return tables.integrations_twitch.map((r) => r.login_refused_at);
}

describe("markTwitchLoginRefused", () => {
  test("marks the channel whose refresh token was refused, and no other", async () => {
    expect(await marked("refused", row(), row({ twitch_user_id: "channel-2" }))).toEqual([expect.any(String), null]);
  });

  test("leaves a channel alone that got another refresh token since", async () => {
    expect(await marked("refused", row({ refresh_token_ciphertext: "signed in again" }))).toEqual([null]);
  });

  test("marks a channel without a refresh token", async () => {
    expect(await marked(null, row({ refresh_token_ciphertext: null }))).toEqual([expect.any(String)]);
    expect(await marked(null, row())).toEqual([null]);
  });

  test("keeps the time of the first refusal", async () => {
    expect(await marked("refused", row({ login_refused_at: "2026-12-01T00:00:00Z" }))).toEqual(["2026-12-01T00:00:00Z"]);
  });
});

test("isTwitchLoginRefused", async () => {
  const refused = (rows: TestRow[]) => isTwitchLoginRefused(createTestClient({ integrations_twitch: rows }));
  expect(await refused([row({ login_refused_at: "2026-12-01T00:00:00Z" })])).toBe(true);
  expect(await refused([row()])).toBe(false);
  expect(await refused([])).toBe(false);
});
