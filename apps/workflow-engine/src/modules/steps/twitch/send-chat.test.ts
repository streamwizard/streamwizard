import { describe, expect, test } from "bun:test";
import { sendChatHandler } from "./send-chat";
import { BROADCASTER, ctx, scope, servicesWith } from "./test-kit";

function chat() {
  const sent: string[] = [];
  const services = servicesWith({
    chat: { sendMessage: async (p: { message: string }) => (sent.push(p.message), { data: [{ message_id: "m1", is_sent: true }] }) },
  });
  return { sent, services };
}

const config = { message: "Welcome {{ event.from.name }}!", sendAs: "bot" };

describe("send chat message", () => {
  test("sends the filled-in message and remembers its id for the loop guard", async () => {
    const { sent, services } = chat();
    const remembered: unknown[] = [];
    const rememberSentMessage = async (...args: unknown[]) => void remembered.push(args);
    const result = await sendChatHandler.run({ config, scope, ctx, services: { ...services, rememberSentMessage } });
    expect(sent).toEqual(["Welcome SampleViewer!"]);
    expect(remembered).toEqual([["m1", BROADCASTER, 0, null]]);
    expect(result).toEqual({ ok: true, message: "Sent a chat message", outputs: { messageId: "m1" } });
  });

  test("a sent message whose id can't be remembered still counts as sent, so it isn't sent again", async () => {
    const { sent, services } = chat();
    const rememberSentMessage = async () => Promise.reject(new Error("redis blip"));
    expect(await sendChatHandler.run({ config, scope, ctx, services: { ...services, rememberSentMessage } })).toMatchObject({ ok: true, outputs: { messageId: "m1" } });
    expect(sent).toHaveLength(1);
  });

  test("a message Twitch doesn't show is a skip with its reason, so the run goes on", async () => {
    const drop_reason = { code: "slow_mode", message: "This room is in slow mode." };
    const dropped = servicesWith({ chat: { sendMessage: async () => ({ data: [{ message_id: "", is_sent: false, drop_reason }] }) } });
    expect(await sendChatHandler.run({ config, scope, ctx, services: dropped })).toEqual({ skip: "Twitch didn't show the message: This room is in slow mode." });
  });
});
