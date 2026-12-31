import { beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { addRow, addTicketConfig, fakeGuild, fakeMessage, resetTicketTest } from "@/lib/tickets/test-support";
import type { AppEnv } from "../types";

// A staff reply from the dashboard. A saved answer in it can name the opener.

const { ticketRoutes } = await import("./tickets");

const CHANNEL = "1000000000000000505";

beforeEach(resetTicketTest);

async function reply(content: string, opener: { opener_discord_user_id: string; opener_name: string }): Promise<string | undefined> {
  const server = fakeGuild("reply");
  addTicketConfig(server.guild.id);
  const { channel } = server.addChannel(CHANNEL);
  addRow("discord_tickets", { guild_id: server.guild.id, channel_id: CHANNEL, ticket_number: 1, subject: "It broke", category: "bug", ...opener });
  let posted: { data: { description?: string } } | undefined;
  channel.send = (async ({ embeds }: { embeds: (typeof posted)[] }) => {
    posted = embeds[0];
    return { ...fakeMessage("reply", server.addMember("staff"), "2026-01-02T00:00:00.000Z"), inGuild: () => false };
  }) as unknown as typeof channel.send;

  const app = new Hono<AppEnv>().use(async (c, next) => {
    c.set("guild", server.guild);
    await next();
  });
  const res = await app.route("/", ticketRoutes).request(`/tickets/${CHANNEL}/message`, {
    method: "POST",
    body: JSON.stringify({ authorName: "Staff", authorAvatarUrl: null, content }),
  });
  expect(res.status).toBe(200);
  return posted?.data.description;
}

test("a reply names the opener", async () => {
  expect(await reply("Hi [member.mention]", { opener_discord_user_id: "70000000000000002", opener_name: "Alice" })).toBe("Hi <@70000000000000002>");
});

test("a reply has no broken mention when the opener deleted their account", async () => {
  expect(await reply("Hi [member.mention]", { opener_discord_user_id: "deleted", opener_name: "Deleted user" })).toBe("Hi Deleted user");
});
