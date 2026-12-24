import { expect, test } from "bun:test";
import type { UserIdentity } from "@supabase/supabase-js";
import { toSignInMethods } from "./sign-in-methods";

const CHANNEL = "1001";

const identity = (provider: string, accountId: string, data: Record<string, unknown> = {}): UserIdentity => ({
  id: accountId,
  identity_id: `row-${accountId}`,
  user_id: "u1",
  provider,
  identity_data: data,
  created_at: "2026-01-01T00:00:00.000Z",
  last_sign_in_at: "2026-02-01T00:00:00.000Z",
});

const locks = (identities: UserIdentity[]) => toSignInMethods(identities, CHANNEL).map(({ id, locked }) => [id, locked]);

test("the Twitch account the channel belongs to stays, everything else can go", () => {
  expect(locks([identity("twitch", CHANNEL), identity("twitch", "2002"), identity("discord", "3003")])).toEqual([
    [`row-${CHANNEL}`, "channel"],
    ["row-2002", null],
    ["row-3003", null],
  ]);
});

test("a Discord account with the channel's number is still only a Discord account", () => {
  expect(locks([identity("twitch", "2002"), identity("discord", CHANNEL)])).toEqual([
    ["row-2002", null],
    [`row-${CHANNEL}`, null],
  ]);
});

test("the only sign-in method stays, also without a Twitch link", () => {
  expect(locks([identity("discord", "3003")])).toEqual([["row-3003", "last"]]);
  expect(toSignInMethods([identity("twitch", CHANNEL)], null).map(({ locked }) => locked)).toEqual(["last"]);
});

test("shows the provider's name for the account, and copes without one", () => {
  const [twitch, discord, other] = toSignInMethods(
    [
      identity("twitch", CHANNEL, { nickname: "ann", email: "ann@example.com" }),
      identity("discord", "3003", { full_name: "ann.d" }),
      identity("github", "4004", { full_name: " " }),
    ],
    CHANNEL,
  );
  expect(twitch).toMatchObject({ label: "Twitch", name: "ann" });
  expect(discord).toMatchObject({ label: "Discord", name: "ann.d" });
  expect(other).toMatchObject({ label: "github", name: null });
});

test("leaves out a Discord whose link isn't finished: it doesn't sign in", () => {
  const discord = (accountId: string, link_finished?: boolean) => identity("discord", accountId, { link_finished });
  expect(locks([identity("twitch", CHANNEL), discord("1", false), discord("2", true), discord("3")])).toEqual([
    [`row-${CHANNEL}`, "channel"],
    ["row-2", null],
    ["row-3", null],
  ]);
  expect(locks([identity("twitch", "2002"), discord("1", false)])).toEqual([["row-2002", "last"]]);
});
