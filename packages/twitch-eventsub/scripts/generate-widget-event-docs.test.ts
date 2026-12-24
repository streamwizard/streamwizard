import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { DEMO_EVENT_TYPES } from "@repo/schemas/widgets/demo-events";
import { outPath, page } from "./generate-widget-event-docs";

const listed = [...page.matchAll(/^## `([^`]+)`$/gm)].map((match) => match[1]!);

test("the event reference lists what reaches a widget, and nothing else", () => {
  expect(listed).toContain("channel.follow");
  expect(listed).toContain("automod.message.hold");
  expect(listed).toContain("streamwizard.geo");
  // Twitch has these, but we don't subscribe to them for the overlays.
  expect(listed).not.toContain("channel.charity_campaign.donate");
  expect(listed).not.toContain("stream.online");
});

// DEMO_EVENT_TYPES is also what the server sends on as a test event.
test("the test panel of the editors offers these events, and nothing else", () => {
  expect([...DEMO_EVENT_TYPES].sort()).toEqual([...listed].sort());
});

test("the page is up to date: bun run scripts/generate-widget-event-docs.ts", () => {
  expect(readFileSync(outPath, "utf8") === page).toBe(true);
});
