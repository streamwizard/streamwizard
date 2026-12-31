import { afterAll, beforeEach, expect, it, mock, spyOn } from "bun:test";

const reported: { message: string; guildId: unknown }[] = [];
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({
  ...realSentry,
  reportError: (error: Error, _area: string, context: { guildId?: string }) =>
    void reported.push({ message: error.message, guildId: context.guildId }),
}));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const erased: Record<string, string[]> = {};
let failsIn: string | null;
const forget = spyOn(await import("@repo/supabase/queries/discord/servers/member-numbers"), "forgetMemberNumbers");
const { eraseDeparted, memberIsGone } = await import("./departed");

beforeEach(() => {
  forget.mockImplementation(async (_client, guildId, userIds) => {
    if (guildId === failsIn) throw new Error("the delete failed");
    (erased[guildId] ??= []).push(...userIds);
  });
});
afterAll(() => mock.restore());

it("goes on with the other servers when one fails, and tries that one again", async () => {
  memberIsGone("one", "1");
  memberIsGone("two", "2");

  failsIn = "one";
  await eraseDeparted();
  expect(erased).toEqual({ two: ["2"] });
  expect(reported).toEqual([{ message: "the delete failed", guildId: "one" }]);

  failsIn = null;
  await eraseDeparted();
  expect(erased).toEqual({ two: ["2"], one: ["1"] });
});
