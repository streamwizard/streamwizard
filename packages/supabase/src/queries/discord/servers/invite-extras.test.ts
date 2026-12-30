import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { listInviteExtras, saveInviteExtras } from "./invite-extras";

const link = (code: string, values: TestRow = {}): TestRow => ({ guild_id: "one", code, name: null, source: "discord", gone_at: null, ...values });

describe("what a link does", () => {
  it("is saved, changed and taken away for that link of that server only", async () => {
    const tables = {
      discord_invite_links: [link("bio", { name: "Instagram" }), link("panel")],
      discord_invite_extras: [{ id: "x", guild_id: "two", code: "bio", role_id: "9", welcome_text: null }] as TestRow[],
    };
    const { client } = createServerTestClient(tables);
    await saveInviteExtras(client, "one", { code: "bio", roleId: "1", welcomeText: null });
    expect(await listInviteExtras(client, "one")).toEqual([{ code: "bio", name: "Instagram", roleId: "1", welcomeText: null, isGone: false }]);

    await saveInviteExtras(client, "one", { code: "bio", roleId: null, welcomeText: "Hi" });
    expect(await listInviteExtras(client, "one")).toMatchObject([{ code: "bio", roleId: null, welcomeText: "Hi" }]);

    await saveInviteExtras(client, "one", { code: "bio", roleId: null, welcomeText: null });
    expect(await listInviteExtras(client, "one")).toEqual([]);
    expect(tables.discord_invite_extras).toMatchObject([{ guild_id: "two", role_id: "9" }]);
  });

  it("says which link is gone, and leaves out the ones of voice channels", async () => {
    const { client } = createServerTestClient({
      discord_invite_links: [link("bio", { gone_at: "2027-03-01T12:00:00Z" }), link("talk", { source: "voice" })],
      discord_invite_extras: ["bio", "talk"].map((code) => ({ guild_id: "one", code, role_id: "1", welcome_text: null })),
    });
    expect(await listInviteExtras(client, "one")).toMatchObject([{ code: "bio", isGone: true }]);
  });
});
