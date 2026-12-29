import { describe, expect, test } from "bun:test";
import { discordLookupMember, discordLookupTwitch } from "@repo/workflows/catalog/discord-members";
import { StepOutputsSchema } from "@repo/workflows/queues";
import { readStepRunDetail } from "@repo/workflows/run-detail";
import type { LinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { ctx } from "../twitch/test-kit";
import type { StepServices } from "../types";
import { lookupMemberHandler, lookupTwitchHandler } from "./lookups";
import { discordServices, fakeDiscord, MINE, MINE_TOO, THEIRS, VIEWER, VIP } from "./test-kit";

const discord = fakeDiscord();
const RAIDER = "67890";
const scope = { event: { member: { id: VIEWER }, from: { id: RAIDER } }, steps: {} };
const linked = (guildIds: string[]): LinkedViewer => ({ discord_user_id: VIEWER, twitch_user_id: RAIDER, twitch_login: "raider", twitch_display_name: "Raider", guildIds });
const servers = { [ctx.userId]: [MINE, MINE_TOO], other: [THEIRS] };

const twitch = {
  search: { lookupUser: async (id: string) => ({ id, login: "raider", display_name: "Raider", created_at: new Date(Date.now() - 100 * 86_400_000).toISOString() }) },
  followers: { getFollowInfo: async () => ({ followed_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }) },
  subscriptions: { getViewerSubscriptionTier: async () => "2000" },
  channels: { getChannelInformation: async () => ({ game_name: "Minecraft" }) },
};

const inDiscord = (services: StepServices, userId = "{{ event.from.id }}") => lookupMemberHandler.run({ config: discordLookupMember.config.parse({ userId }), scope, ctx, services });
const member = (services: StepServices, over: Partial<typeof ctx> = {}, memberId = "{{ event.member.id }}") =>
  lookupMemberHandler.run({ config: discordLookupMember.config.parse({ personFrom: "discord", memberId }), scope, ctx: { ...ctx, ...over }, services });
const NO_FACTS = { roles: null, daysInServer: null, accountDays: null, isBoosting: null };
const onTwitch = (services: StepServices, memberId = "{{ event.member.id }}") => lookupTwitchHandler.run({ config: discordLookupTwitch.config.parse({ memberId }), scope, ctx, services });

describe("who somebody is on the other platform", () => {
  test("their Discord account, with the name people see in the server", async () => {
    const { services } = discordServices({ linked: [linked([MINE])], servers });
    expect(await inDiscord(services)).toMatchObject({ ok: true, message: "Found User 3", outputs: { linked: true, name: "User 3", id: VIEWER, roles: [] } });
  });

  test("their Twitch account, with what Look up a viewer gives", async () => {
    const { services } = discordServices({ linked: [linked([MINE])], servers }, twitch);
    expect(await onTwitch(services)).toEqual({
      ok: true,
      message: "Looked up Raider",
      outputs: { linked: true, id: RAIDER, name: "Raider", accountAge: "3 months, 10 days", accountAgeDays: 100, follows: true, followTime: "10 days", followDays: 10, subTier: "2", isSubscriber: true, lastGame: "Minecraft", channelLink: "https://twitch.tv/raider" },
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
      { ok: true, outputs: { linked: false, name: "", id: "", ...NO_FACTS } },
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

describe("a Discord member as they are right now", () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

  test("their roles by name without @everyone, how long they are here and whether they boost", async () => {
    discord.state.guilds[MINE]!.members[VIEWER] = [VIP];
    discord.state.memberDetails[VIEWER] = { nick: "Mia", joined_at: daysAgo(3), premium_since: daysAgo(1) };
    const result = await member(discordServices({ servers }).services);
    expect(result).toMatchObject({ ok: true, message: "Found Mia", outputs: { name: "Mia", id: VIEWER, daysInServer: 3, isBoosting: true } });
    const outputs = ("ok" in result && result.outputs) || {};
    expect(outputs.roles).toEqual([{ id: VIP, name: "VIP" }]);
    expect(outputs.accountDays).toBeGreaterThan(1000);
    // What the next step's job and the history take.
    expect(StepOutputsSchema.safeParse({ n1: outputs }).success).toBe(true);
    expect(readStepRunDetail({ outputs }).outputs).toEqual(outputs);
  });

  test("what Discord doesn't say isn't a no", async () => {
    expect(await member(discordServices({ servers }).services)).toMatchObject({ outputs: { roles: [], daysInServer: null, isBoosting: null } });
    discord.state.memberDetails[VIEWER] = { roles: undefined };
    await expect(member(discordServices({ servers }).services)).rejects.toMatchObject({ retryable: true });
  });

  test("somebody who left is skipped, also when they are in another server of the streamer", async () => {
    delete discord.state.guilds[MINE]!.members[VIEWER];
    const { services } = discordServices({ servers });
    expect(await member(services, { eventServerId: MINE })).toEqual({ skip: "They aren't in your Discord server any more, so there was nobody to look up." });
    expect(await member(services, { eventServerId: null })).toMatchObject({ ok: true, outputs: { id: VIEWER } });
  });

  test("somebody in a server of another streamer is never found there", async () => {
    for (const id of [MINE, MINE_TOO]) delete discord.state.guilds[id]!.members[VIEWER];
    expect(await member(discordServices({ servers }).services, { eventServerId: THEIRS })).toMatchObject({ skip: expect.any(String) });
  });

  test("Discord not answering is tried again", async () => {
    discord.state.silent = true;
    await expect(member(discordServices({ servers }).services)).rejects.toMatchObject({ retryable: true });
  });
});
