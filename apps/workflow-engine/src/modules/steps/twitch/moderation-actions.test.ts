import { describe, expect, test } from "bun:test";
import { twitchChatMessage } from "@repo/workflows/catalog/twitch";
import { chatModeSettings, deleteMessageHandler, vipHandler, warnHandler } from "./moderation-actions";
import { BROADCASTER, ctx, httpError, scope, servicesWith } from "./test-kit";

describe("moderation steps", () => {
  test("a chat mode change sends only that mode, with its setting when turned on", () => {
    const base = { slowSeconds: 10, followMinutes: 60, delaySeconds: "4" as const };
    expect(chatModeSettings({ ...base, mode: "slow", state: "on" })).toEqual({ slow_mode: true, slow_mode_wait_time: 10 });
    expect(chatModeSettings({ ...base, mode: "followers", state: "off" })).toEqual({ follower_mode: false });
    expect(chatModeSettings({ ...base, mode: "emotes", state: "on" })).toEqual({ emote_mode: true });
    expect(chatModeSettings({ ...base, mode: "delay", state: "on" })).toEqual({ non_moderator_chat_delay: true, non_moderator_chat_delay_duration: 4 });
    expect(chatModeSettings({ ...base, mode: "delay", state: "off" })).toEqual({ non_moderator_chat_delay: false });
  });

  test("deletes the message that started the run, never the streamer's own or without a chat trigger", async () => {
    const deleted: string[] = [];
    const services = servicesWith({ moderation: { deleteChatMessage: async (id: string) => void deleted.push(id) } });
    const chat = { event: twitchChatMessage.sample.data, steps: {} };
    await deleteMessageHandler.run({ config: {}, scope: chat, ctx, services });
    expect(deleted).toEqual(["sample-message"]);
    expect(await deleteMessageHandler.run({ config: {}, scope, ctx, services })).toMatchObject({ skip: "There was no Twitch chat message to delete." });
    const own = { event: { ...twitchChatMessage.sample.data, user: { id: BROADCASTER, login: "me", name: "Me" } }, steps: {} };
    expect(await deleteMessageHandler.run({ config: {}, scope: own, ctx, services })).toEqual({ skip: "Your own messages aren't deleted." });
  });

  test("warns the person with the filled-in reason; never yourself", async () => {
    const warned: unknown[] = [];
    const services = servicesWith({ moderation: { warnUser: async (p: unknown) => void warned.push(p) } });
    await warnHandler.run({ config: { userId: "{{ event.from.id }}", reason: "Calm down {{ event.from.name }}" }, scope, ctx, services });
    expect(warned).toEqual([{ userId: "67890", reason: "Calm down SampleViewer" }]);
    const self = await warnHandler.run({ config: { userId: BROADCASTER, reason: "x" }, scope, ctx, services });
    expect(self).toEqual({ skip: "You can't warn yourself." });
  });

  test("already a VIP or a mod, and no spots left are skips that say so", async () => {
    const already = servicesWith({ moderation: { setVip: async () => Promise.reject(httpError(422)) } });
    expect(await vipHandler.run({ config: { userId: "67890", state: "add" }, scope, ctx, services: already })).toEqual({ skip: "They're already a VIP, or a mod (take mod away first)." });
    const full = servicesWith({ moderation: { setVip: async () => Promise.reject(httpError(409)) } });
    expect(await vipHandler.run({ config: { userId: "67890", state: "add" }, scope, ctx, services: full })).toEqual({ skip: "Your channel has no VIP spots left." });
  });
});
