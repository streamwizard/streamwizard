import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as auth from "@/lib/auth";
import * as access from "./access";
import { getOwnDiscordServer, requireDiscordServer } from "./page";

const GUILD = "500000000000000021";
const signedIn = spyOn(auth, "getPageAuthContext");
const check = spyOn(access, "checkDiscordServer");
afterAll(() => {
  signedIn.mockRestore();
  check.mockRestore();
});
beforeEach(() => void signedIn.mockReset().mockResolvedValue({ user: { id: "user-1" } } as never));

const active = { status: "active", server: { guild_id: GUILD } } as never;
const stopped = { status: "stopped", why: "no_plan", server: { guild_id: GUILD } } as never;

test("a page gets the server of whoever is signed in", async () => {
  check.mockResolvedValue(active);
  expect(await requireDiscordServer(GUILD)).toBe(active);
  expect(check.mock.lastCall).toEqual(["user-1", GUILD]);
});

test("a server that isn't theirs is a 404 on every page", async () => {
  check.mockResolvedValue({ status: "not_found" });
  for (const page of [getOwnDiscordServer, requireDiscordServer]) {
    await expect(page(GUILD)).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  }
});

test("a stopped server only has its overview, which says why", async () => {
  check.mockResolvedValue(stopped);
  expect(await getOwnDiscordServer(GUILD)).toBe(stopped);
  await expect(requireDiscordServer(GUILD)).rejects.toMatchObject({ digest: expect.stringContaining(`;/dashboard/discord/${GUILD};`) });
});
