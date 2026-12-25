import { describe, expect, test } from "bun:test";
import { discordGiveRole, discordRemoveRole } from "@repo/workflows/catalog/discord-members";
import type { LinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { ctx } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { NOT_LINKED } from "./person";
import { giveRoleHandler, removeRoleHandler } from "./roles";
import { discordServices, fakeDiscord, MINE, MINE_TOO, MOD, STAFF, THEIR_ROLE, THEIRS, VIEWER, VIP } from "./test-kit";

const discord = fakeDiscord();
const RAIDER = "67890";
const scope = { event: { member: { id: VIEWER }, from: { id: RAIDER } }, steps: {} };
const linked = (guildIds: string[]): LinkedViewer => ({ discord_user_id: VIEWER, twitch_user_id: RAIDER, twitch_login: "raider", twitch_display_name: "Raider", guildIds });

const member = { personFrom: "discord", memberId: "{{ event.member.id }}", roleId: VIP };
const viewer = { personFrom: "twitch", userId: "{{ event.from.id }}", roleId: VIP };
const give = (services: StepServices, config: object, over: Partial<StepContext> = {}) =>
  giveRoleHandler.run({ config: discordGiveRole.config.parse(config), scope, ctx: { ...ctx, ...over }, services });
const take = (services: StepServices, config: object) => removeRoleHandler.run({ config: discordRemoveRole.config.parse(config), scope, ctx, services });
const held = () => discord.state.guilds[MINE]?.members;

describe("Give a Discord role", () => {
  test("asks for it and doesn't touch Discord itself", async () => {
    const { services, rows } = discordServices();
    expect(await give(services, { ...member, days: 7 })).toEqual({ ok: true, message: "User 3 gets VIP within about 20 seconds, for 7 days", outputs: undefined });
    expect(rows.requested).toEqual([{ guildId: MINE, runId: ctx.runId, stepId: "2", roleId: VIP, days: 7, person: { discordUserId: VIEWER } }]);
    expect(discord.changes).toEqual([]);
  });

  test("once, also when the step runs again after it was put off", async () => {
    const { services, rows } = discordServices();
    await give(services, member);
    expect(await give(services, member, { seq: ctx.seq + 1, tries: 1 })).toMatchObject({ ok: true });
    expect(rows.requested).toHaveLength(1);
    await give(services, member, { seq: ctx.seq + 1 });
    expect(rows.requested).toHaveLength(2);
  });

  test("a Twitch viewer gets it by the link they made", async () => {
    const { services, rows } = discordServices({ linked: [linked([MINE])] });
    expect(await give(services, viewer)).toMatchObject({ ok: true, outputs: { linked: true } });
    expect(rows.requested[0]).toMatchObject({ days: null, person: { discordUserId: VIEWER } });
  });

  test("not linked, linked elsewhere and linked but not in this server get the same answer", async () => {
    for (const people of [[], [linked([THEIRS])], [linked([MINE_TOO])]]) {
      const { services, rows } = discordServices({ linked: people, servers: { [ctx.userId]: [MINE, MINE_TOO], other: [THEIRS] } });
      expect(await give(services, viewer)).toEqual({ skip: NOT_LINKED });
      expect(rows.requested).toEqual([]);
      expect(await give(services, { ...viewer, notLinked: "30" })).toEqual({ ok: true, message: `${NOT_LINKED} They get VIP if that changes within 30 days`, outputs: { linked: false } });
      expect(rows.requested).toMatchObject([{ person: { twitchUserId: RAIDER, waitDays: 30 } }]);
    }
  });

  test("so does somebody who linked and left the server since", async () => {
    delete discord.state.guilds[MINE]?.members[VIEWER];
    const { services, rows } = discordServices({ linked: [linked([MINE])] });
    expect(await give(services, viewer)).toEqual({ skip: NOT_LINKED });
    expect(await take(services, viewer)).toEqual({ skip: NOT_LINKED });
    expect(await give(services, { ...viewer, notLinked: "30" })).toEqual({ ok: true, message: `${NOT_LINKED} They get VIP if that changes within 30 days`, outputs: { linked: false } });
    expect(rows.requested).toMatchObject([{ person: { twitchUserId: RAIDER, waitDays: 30 } }]);
  });

  test("somebody who isn't in the server, or nobody at all, is a skip", async () => {
    const { services, rows } = discordServices();
    expect(await give(services, { ...member, memberId: "200000000000000088" })).toEqual({ skip: "They aren't in your Discord server." });
    expect(await give(services, { ...member, memberId: "{{ event.from.id }}" })).toEqual({ skip: "There was nobody to change a role for." });
    expect(rows.requested).toEqual([]);
  });

  test("the role is checked at this moment, whatever was saved", async () => {
    const { services, rows } = discordServices({ servers: { [ctx.userId]: [MINE], other: [THEIRS] } });
    for (const roleId of [THEIR_ROLE, MOD, STAFF]) {
      await expect(give(services, { ...member, roleId })).rejects.toMatchObject({ retryable: false });
      await expect(take(services, { ...member, roleId })).rejects.toMatchObject({ retryable: false });
    }
    expect([rows.requested, rows.roleLog, discord.changes]).toEqual([[], [], []]);
  });
});

describe("Take off a Discord role", () => {
  const wearsVip = () => {
    const members = held();
    if (members) members[VIEWER] = [VIP];
  };

  test("ends what we promised, marks the change and then takes it off", async () => {
    wearsVip();
    const { services, rows } = discordServices({ linked: [linked([MINE])] });
    expect(await take(services, member)).toEqual({ ok: true, message: "Took VIP off User 3" });
    expect(rows.roleLog).toEqual([`end ${VIEWER} ${RAIDER} ${VIP}`, `mark ${VIEWER} ${VIP}`]);
    expect(discord.changes).toMatchObject([{ method: "DELETE", path: `/guilds/${MINE}/members/${VIEWER}/roles/${VIP}` }]);
    expect(held()?.[VIEWER]).toEqual([]);
  });

  test("the role stays when the change can't be marked", async () => {
    wearsVip();
    const { services } = discordServices();
    if (!services.discord) throw new Error("no Discord");
    const broken = { ...services, discord: { ...services.discord, markRoleChanges: () => Promise.reject(new Error("db blip")) } };
    await expect(take(broken, member)).rejects.toThrow("db blip");
    expect(held()?.[VIEWER]).toEqual([VIP]);
  });

  test("a lost answer is tried again and ends the same", async () => {
    wearsVip();
    discord.loseNextAnswer();
    const { services } = discordServices();
    await expect(take(services, member)).rejects.toMatchObject({ retryable: true });
    expect(await take(services, member)).toEqual({ skip: "User 3 doesn't have VIP." });
    expect(held()?.[VIEWER]).toEqual([]);
  });

  test("a viewer who only waits for the role stops waiting", async () => {
    const { services, rows } = discordServices();
    expect(await take(services, viewer)).toEqual({ skip: NOT_LINKED });
    expect(rows.roleLog).toEqual([`end - ${RAIDER} ${VIP}`]);
    expect(discord.changes).toEqual([]);
  });
});
