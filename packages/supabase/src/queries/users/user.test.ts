import { describe, expect, test } from "bun:test";
import { updateTwitchTokens } from "./user";

const tokens = {
  access_token_ciphertext: "a",
  access_token_iv: "b",
  access_token_tag: "c",
  refresh_token_ciphertext: "d",
  refresh_token_iv: "e",
  refresh_token_tag: "f",
};

// The chain updateTwitchTokens calls: from().update().eq().select().
function fakeClient(result: { data: unknown[] | null; error: unknown }) {
  const chain = { update: () => chain, eq: () => chain, select: async () => result };
  return { from: () => chain } as unknown as Parameters<typeof updateTwitchTokens>[0];
}

describe("updateTwitchTokens", () => {
  test("ok when the Twitch row was updated", async () => {
    const { error } = await updateTwitchTokens(fakeClient({ data: [{ user_id: "u1" }], error: null }), "u1", tokens);
    expect(error).toBeNull();
  });

  test("an error when no Twitch row matched, so the tokens aren't lost silently", async () => {
    const { error } = await updateTwitchTokens(fakeClient({ data: [], error: null }), "u1", tokens);
    expect(error).toBeInstanceOf(Error);
  });

  test("passes a database error through", async () => {
    const dbError = new Error("boom");
    const { error } = await updateTwitchTokens(fakeClient({ data: null, error: dbError }), "u1", tokens);
    expect(error).toBe(dbError);
  });
});
