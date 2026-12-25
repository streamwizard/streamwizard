import { beforeEach, describe, expect, test } from "bun:test";
import type { GuildMember, OverwriteData } from "discord.js";
import { computeTicketOverwrites } from "@/lib/tickets/access";
import {
  addRow,
  addTicketConfig,
  BOT_ID,
  db,
  discordError,
  fakeGuild,
  resetTicketTest,
  STAFF_ROLE,
  timeline,
  type FakeChannel,
  type FakeGuild,
} from "@/lib/tickets/test-support";

const { addMember, moveTicket, releaseTicket, removeMember, transferTicket } = await import("./actions");

let guilds = 0;
let server: FakeGuild;
let channel: FakeChannel;
let staff: GuildMember;
let friend: GuildMember;

/** An open ticket whose channel matches its row. */
function setUp({ ticket = {}, members = [], hides = false }: { ticket?: Record<string, unknown>; members?: string[]; hides?: boolean } = {}): void {
  server = fakeGuild(`manage-${++guilds}`);
  const id = server.guild.id;
  addTicketConfig(id, { claim_hides_from_other_staff: hides }, [
    { slug: "bug", name: "Bug" },
    { slug: "billing", name: "Billing", discord_category_id: "billing-parent", staff_role_ids: ["billing-role"] },
  ]);
  staff = server.addMember("staff", { roleIds: [STAFF_ROLE] });
  friend = server.addMember("friend");
  server.addMember("opener");
  server.addCategory("billing-parent");
  const row = addRow("discord_tickets", {
    guild_id: id,
    channel_id: "ticket-channel",
    ticket_number: 1,
    subject: "Overlay is stuck",
    category: "bug",
    opener_discord_user_id: "opener",
    opener_name: "Opener",
    ...ticket,
  });
  for (const member of members) addRow("discord_ticket_members", { ticket_id: row.id, discord_user_id: member, name: member });
  channel = server.addChannel("ticket-channel", {
    parentId: "tickets",
    overwrites: computeTicketOverwrites({
      everyoneRoleId: id,
      botId: BOT_ID,
      settings: { staff_role_id: STAFF_ROLE, claim_hides_from_other_staff: hides },
      category: { staff_role_ids: [] },
      ticket: { opener_discord_user_id: "opener", claimed_by_discord_user_id: (ticket.claimed_by_discord_user_id as string) ?? null },
      memberIds: members,
      roleExists: () => true,
    }),
  });
}

/** Who the channel's permissions name. */
const inChannel = () => [...(channel.channel.permissionOverwrites.cache as unknown as Map<string, OverwriteData>).keys()];
const events = () => timeline.map((entry) => entry.type);

beforeEach(resetTicketTest);

describe("a change whose Discord step failed can be done again", () => {
  test("add", async () => {
    setUp();
    channel.failOnce.permissions = discordError(50013);
    await expect(addMember(channel.channel, staff, friend)).rejects.toThrow();
    expect(await addMember(channel.channel, staff, friend)).toMatchObject({ ok: true });
    expect(inChannel()).toContain("friend");
    expect(events()).toEqual(["member_added"]);
  });

  test("remove", async () => {
    setUp({ members: ["friend"] });
    channel.failOnce.permissions = discordError(50013);
    await expect(removeMember(channel.channel, staff, friend)).rejects.toThrow();
    expect(await removeMember(channel.channel, staff, friend)).toMatchObject({ ok: true });
    expect(inChannel()).not.toContain("friend");
    expect(events()).toEqual(["member_removed"]);
  });

  test("move, when the channel couldn't go to the new category", async () => {
    setUp();
    channel.failOnce.setParent = discordError(50013);
    await expect(moveTicket(channel.channel, staff, "billing")).rejects.toThrow();
    expect(db.discord_tickets).toMatchObject([{ category: "bug" }]);
    expect(await moveTicket(channel.channel, staff, "billing")).toMatchObject({ ok: true });
    expect(channel.parentId).toBe("billing-parent");
    expect(inChannel()).toContain("billing-role");
  });

  test("move, when the new staff couldn't be let in", async () => {
    setUp();
    channel.failOnce.permissions = discordError(50013);
    await expect(moveTicket(channel.channel, staff, "billing")).rejects.toThrow();
    expect(await moveTicket(channel.channel, staff, "billing")).toMatchObject({ ok: true });
    expect(inChannel()).toContain("billing-role");
    expect(events()).toEqual(["moved"]);
  });

  test("transfer", async () => {
    setUp();
    channel.failOnce.permissions = discordError(50013);
    await expect(transferTicket(channel.channel, staff, friend)).rejects.toThrow();
    expect(await transferTicket(channel.channel, staff, friend)).toMatchObject({ ok: true });
    expect(inChannel()).toEqual(expect.arrayContaining(["friend", "opener"]));
    // The previous owner stays as an added member; the new owner isn't one.
    expect(db.discord_ticket_members!.map((row) => row.discord_user_id)).toEqual(["opener"]);
    expect(events()).toEqual(["transferred"]);
  });

  test("release", async () => {
    setUp({ hides: true, ticket: { claimed_by_discord_user_id: "staff", claimed_by_name: "Staff" } });
    expect(inChannel()).not.toContain(STAFF_ROLE);
    channel.failOnce.permissions = discordError(50013);
    await expect(releaseTicket(channel.channel, staff)).rejects.toThrow();
    expect(await releaseTicket(channel.channel, staff)).toMatchObject({ ok: true });
    expect(inChannel()).toContain(STAFF_ROLE);
    expect(events()).toEqual(["unclaimed"]);
  });
});

test("a ticket that was hidden is back for the team after a release, also when hiding was switched off since", async () => {
  setUp({ hides: true, ticket: { claimed_by_discord_user_id: "staff", claimed_by_name: "Staff" } });
  expect(inChannel()).not.toContain(STAFF_ROLE);
  db.discord_ticket_settings!.find((row) => row.guild_id === server.guild.id)!.claim_hides_from_other_staff = false;
  expect(await releaseTicket(channel.channel, staff)).toMatchObject({ ok: true });
  expect(inChannel()).toContain(STAFF_ROLE);
});

describe("a change that is already done is refused", () => {
  test("add, remove, move, transfer and release", async () => {
    setUp({ hides: true, members: ["friend"] });
    expect(await addMember(channel.channel, staff, friend)).toMatchObject({ ok: false });
    expect(await removeMember(channel.channel, staff, staff)).toMatchObject({ ok: false });
    expect(await moveTicket(channel.channel, staff, "bug")).toMatchObject({ ok: false });
    expect(await transferTicket(channel.channel, staff, await server.guild.members.fetch("opener"))).toMatchObject({ ok: false });
    expect(await releaseTicket(channel.channel, staff)).toMatchObject({ ok: false });
    expect(events()).toEqual([]);
  });

  test("removing the claimer, who was never added", async () => {
    setUp({ ticket: { claimed_by_discord_user_id: "staff", claimed_by_name: "Staff" } });
    expect(await removeMember(channel.channel, staff, staff)).toMatchObject({ ok: false });
  });
});
