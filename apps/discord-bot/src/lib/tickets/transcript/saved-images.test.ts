import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Collection, type Attachment } from "discord.js";
import { R2Storage } from "@repo/storage";
import { addRow, addTicketConfig, db, failure, fakeGuild, fakeMessage, resetTicketTest } from "@/lib/tickets/test-support";

// An account deletion finds a member's images by what the archive says about
// them, so every image in the bucket has to be named there.

const { env } = await import("@/lib/env");
const { closeTicketChannel } = await import("@/lib/tickets/close/close");

Object.assign(env, {
  R2_ACCOUNT_ID: "account",
  R2_ACCESS_KEY_ID: "key-id-for-tests",
  R2_SECRET_ACCESS_KEY: "key-for-tests",
  R2_ASSETS_BUCKET: "assets",
  NEXT_PUBLIC_CDN_URL: "https://cdn.example.com",
});

const stored = new Set<string>();
const named = () => db.discord_ticket_messages!.flatMap((row) => (row.attachments as { r2_key: string }[]).map((file) => file.r2_key));

beforeEach(() => {
  resetTicketTest();
  stored.clear();
  spyOn(R2Storage.prototype, "putObject").mockImplementation(async (key) => void stored.add(key));
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response("image"), { preconnect: fetch.preconnect }));
});
afterEach(() => mock.restore());

const image = (id: string) => ({ id, name: "proof.png", size: 5, contentType: "image/png", url: `https://cdn.discord.test/${id}` }) as Attachment;

test("a close that has to be tried again leaves no image that the archive doesn't name", async () => {
  const server = fakeGuild("saved-images");
  addTicketConfig(server.guild.id);
  const opener = server.addMember("opener");
  const channel = server.addChannel("ticket-channel");
  addRow("discord_tickets", { guild_id: server.guild.id, channel_id: channel.id, ticket_number: 1, category: "bug", opener_discord_user_id: opener.id });
  channel.history.push(Object.assign(fakeMessage("m1", opener, "2026-01-02T00:00:00.000Z"), { attachments: new Collection([image("a"), image("b")].map((file) => [file.id, file])) }));

  failure.of = (name) => (name === "archive_ticket_message" ? new Error("The database is away") : null);
  expect(await closeTicketChannel(channel.channel, opener)).toBe("transcript_failed");
  failure.of = null;
  expect(await closeTicketChannel(channel.channel, opener)).toBe("closed");

  expect(named()).toHaveLength(2);
  expect([...stored].sort()).toEqual(named().sort());
});
