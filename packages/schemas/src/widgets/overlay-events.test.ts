import { describe, expect, test } from "bun:test";
import { overlayEvents, overlayGets } from "./overlay-events";

const gets = (type: string, elements: string[], customCode?: string) => overlayGets(overlayEvents(elements, customCode), type);

describe("overlayEvents", () => {
  test("built-in widgets get the events they use, together", () => {
    const elements = ["chat_widget", "poll_widget", "text_widget"];
    for (const type of ["channel.chat.message", "channel.chat.clear", "channel.poll.progress"]) expect(gets(type, elements)).toBe(true);
    for (const type of ["channel.chat.user_message_hold", "automod.message.hold", "channel.follow", "streamwizard.geo"]) {
      expect(gets(type, elements)).toBe(false);
    }
  });

  test("every overlay hears what workflows change on it, an empty one too", () => {
    for (const type of ["workflow.overlay_state", "overlay.items_added", "workflow.overlay"]) expect(gets(type, [])).toBe(true);
    expect(gets("channel.chat.message", [])).toBe(false);
  });

  test("a custom widget gets every event for viewers, whatever its code says", () => {
    for (const type of ["channel.follow", "channel.chat.message", "streamwizard.geo", "channel.something_new"]) {
      expect(gets(type, ["custom_widget"], "const kind = 'channel.' + field;")).toBe(true);
    }
  });

  test("a custom widget gets an event for moderators only when its code names it", () => {
    const code = "if (listener === 'channel.moderate') log();";
    expect(gets("channel.moderate", ["custom_widget"], code)).toBe(true);
    expect(gets("channel.chat.user_message_hold", ["custom_widget"], code)).toBe(false);
    expect(gets("channel.moderate", ["custom_widget", "chat_widget"])).toBe(false);
  });

  test("a custom widget gets one ingest sample a second, the extra ones only when its code names them", () => {
    const code = "if (listener === 'streamwizard.ingest_stats') show();";
    expect(gets("streamwizard.ingest_stats", ["custom_widget"], code)).toBe(true);
    expect(gets("streamwizard.ingest_stats_now", ["custom_widget"], code)).toBe(false);
    expect(gets("streamwizard.ingest_stats_now", ["custom_widget"], `${code} 'streamwizard.ingest_stats_now'`)).toBe(true);
  });

  test("an element type from a newer version gets everything", () => {
    for (const type of ["brand_new_widget", "constructor"]) expect(gets("channel.moderate", [type])).toBe(true);
  });
});
