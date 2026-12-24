import { expect, test } from "bun:test";
import { readFileSync } from "fs";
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

test("the page is up to date: bun run scripts/generate-widget-event-docs.ts", () => {
  expect(readFileSync(outPath, "utf8") === page).toBe(true);
});
