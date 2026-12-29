import { describe, expect, test } from "bun:test";
import { discordLookupMember, discordLookupTwitch } from "@repo/workflows/catalog/discord-members";
import type { LinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { ctx } from "../twitch/test-kit";
import type { StepServices } from "../types";
import { lookupMemberHandler, lookupTwitchHandler } from "./lookups";
import { discordServices, fakeDiscord, MINE, MINE_TOO, THEIRS, VIEWER } from "./test-kit";

const discord = fakeDiscord();
const RAIDER = "67890";
const scope = { event: { member: { id: VIEWER }, from: { id: RAIDER } }, steps: {} };
const linked = (guildIds: string[]): LinkedViewer => ({ discord_user_id: VIEWER, twitch_user_id: RAIDER, twitch_login: "raider", twitch_display_name: "Raider", guildIds });
const servers = { [ctx.userId]: [MINE, MINE_TOO], other: [THEIRS] };

const twitch = {
  search: { lookupUser: async (id: string) => ({ id, display_name: "Raider", created_at: new Date(Date.now() - 100 * 86_400_000).toISOString() }) },
  followers: { getFollowInfo: async () => ({ followed_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }) },
  subscriptions: { getViewerSubscriptionTier: async () => "2000" },
};

const inDiscord = (services: StepServices, userId = "{{ event.from.id }}") => lookupMemberHandler.run({ config: discordLookupMember.config.parse({ userId }), scope, ctx, services });
const onTwitch = (services: StepServices, memberId = "{{ event.member.id }}") => lookupTwitchHandler.run({ config: discordLookupTwitch.config.parse({ memberId }), scope, ctx, services });

describe("who somebody is on the other platform", () => {
  test("their Discord account, with the name people see in the server", async () => {
    const { services } = discordServices({ linked: [linked([MINE])], servers });
    expect(await inDiscord(services)).toEqual({ ok: true, message: "Found User 3", outputs: { linked: true, name: "User 3", id: VIEWER } });
  });

  test("their Twitch account, with what Look up a viewer gives", async () => {
    const { services } = discordServices({ linked: [linked([MINE])], servers }, twitch);
    expect(await onTwitch(services)).toEqual({
      ok: true,
      message: "Looked up Raider",
      outputs: { linked: true, id: RAIDER, name: "Raider", accountAge: "3 months, 10 days", accountAgeDays: 100, follows: true, followTime: "10 days", followDays: 10, subTier: "2", isSubscriber: true },
    });
  });

  test("never linked and linked in somebody else's server are the same answer, and later steps can ask for it", async () => {
    const answers = [];
    for (const people of [[], [linked([THEIRS])]]) {
      const { services } = discordServices({ linked: people, servers }, twitch);
      answers.push([await inDiscord(services), await onTwitch(services)]);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject([
      { ok: true, outputs: { linked: false, name: "", id: "" } },
      { ok: true, outputs: { linked: false, name: "", id: "", follows: false, subTier: "" } },
    ]);
  });

  test("every value the catalog promises is there, linked or not", async () => {
    const keys = (outputs: readonly { key: string }[] | undefined) => (outputs ?? []).map(({ key }) => key).sort();
    for (const people of [[], [linked([MINE])]]) {
      const { services } = discordServices({ linked: people, servers }, twitch);
      for (const [result, def] of [[await inDiscord(services), discordLookupMember], [await onTwitch(services), discordLookupTwitch]] as const) {
        expect("ok" in result ? Object.keys(result.outputs ?? {}).sort() : []).toEqual(keys(def.outputs));
      }
    }
  });

  test("somebody who left the server a moment ago isn't linked any more", async () => {
    delete discord.state.guilds[MINE]?.members[VIEWER];
    const { services } = discordServices({ linked: [linked([MINE])], servers });
    expect(await inDiscord(services)).toMatchObject({ ok: true, outputs: { linked: false, id: "" } });
  });

  test("a link that can't be read isn't 'not linked'", async () => {
    const { services } = discordServices({ servers }, twitch);
    if (!services.discord) throw new Error("no Discord");
    const broken = { ...services, discord: { ...services.discord, linkedViewer: () => Promise.reject(new Error("db blip")) } };
    await expect(inDiscord(broken)).rejects.toThrow("db blip");
    await expect(onTwitch(broken)).rejects.toThrow("db blip");
  });
});
