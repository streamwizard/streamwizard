import { describe, expect, test } from "bun:test";
import { DEMO_EVENT_TYPES } from "@repo/schemas/widgets/demo-events";
import { LABEL_EVENT_TYPES } from "@repo/schemas/widgets/stream-labels";
import { OVERLAY_WIDGET_EVENTS, overlayEvents, overlayGets } from "@repo/schemas/widgets/overlay-events";
import { Glob } from "bun";
import { OVERLAY_ITEM_TYPES, type OverlayItemType } from "../types/base";

/** ws-server sends an overlay only what OVERLAY_WIDGET_EVENTS lists, so an event missing there never arrives. */

/** The folder a built-in widget's code is in. */
const FOLDERS: Partial<Record<OverlayItemType, string>> = {
  text_widget: "text",
  image_widget: "media",
  video_widget: "media",
  slideshow_widget: "slideshow",
  shape_widget: "shape",
  timer_widget: "timer",
  clock_widget: "clock",
  clips_widget: "clips",
  clip_display_field: "clips",
  alert_widget: "alert",
  chat_widget: "chat",
  follower_goal_widget: "goal",
  sub_goal_widget: "goal",
  bits_goal_widget: "goal",
  poll_widget: "poll",
  prediction_widget: "prediction",
  queue_widget: "queue",
  ad_widget: "ads",
  uptime_widget: "uptime",
  credits_widget: "credits",
  label_widget: "label",
  emote_widget: "emote",
  combo_widget: "combo",
  hype_train_widget: "hype-train",
  workflow_player_widget: "workflow-player",
  irl_speed_widget: "irl",
  irl_heading_widget: "irl",
  irl_altitude_widget: "irl",
  irl_latitude_widget: "irl",
  irl_longitude_widget: "irl",
  irl_accuracy_widget: "irl",
};

const EVENT_NAME = /["'`]((?:channel|automod|stream|user|streamwizard|workflow|overlay)\.[a-z_]+(?:\.[a-z_]+)*)["'`]/g;

async function eventsNamedIn(folder: string): Promise<string[]> {
  const names = new Set<string>();
  const root = `${import.meta.dir}/../widgets/${folder}`;
  for await (const file of new Glob("**/*.{ts,tsx}").scan(root)) {
    if (file.includes(".test.")) continue;
    for (const [, name] of (await Bun.file(`${root}/${file}`).text()).matchAll(EVENT_NAME)) names.add(name!);
  }
  return [...names];
}

describe("OVERLAY_WIDGET_EVENTS", () => {
  test("has every element type, and custom widgets apart", () => {
    const listed = Object.keys(OVERLAY_WIDGET_EVENTS);
    expect([...listed, "custom_widget"].sort()).toEqual([...OVERLAY_ITEM_TYPES].sort());
    expect(Object.keys(FOLDERS).sort()).toEqual(listed.sort());
  });

  test("has every event a widget's code names", async () => {
    for (const [type, folder] of Object.entries(FOLDERS)) {
      const events = overlayEvents([type]);
      const missing = (await eventsNamedIn(folder)).filter((event) => !overlayGets(events, event));
      expect({ type, missing }).toEqual({ type, missing: [] });
    }
  });

  test("a label gets what it counts, and the start of a stream", () => {
    expect(OVERLAY_WIDGET_EVENTS.label_widget).toEqual([...LABEL_EVENT_TYPES, "streamwizard.user_state"]);
  });

  test("a custom widget gets every event the editor can demo, two of them when its code names them", () => {
    const missed = (code: string) => DEMO_EVENT_TYPES.filter((type) => !overlayGets(overlayEvents(["custom_widget"], code), type));
    expect(DEMO_EVENT_TYPES.length).toBeGreaterThan(10);
    expect(missed("")).toEqual(["channel.unban_request.create", "automod.message.hold"]);
    expect(missed(`["channel.unban_request.create", "automod.message.hold"]`)).toEqual([]);
  });
});
