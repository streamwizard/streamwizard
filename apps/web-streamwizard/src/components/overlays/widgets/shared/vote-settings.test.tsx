import { afterAll, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@repo/ui";
import type { OverlayInspectorAppendProps } from "@/components/overlays/registry/overlay-widget-registry.types";
import * as feed from "./use-twitch-widget-feed";

const read = spyOn(feed, "useTwitchWidgetFeed");
const { PollWidgetSettings } = await import("../poll/poll-widget-settings");
const { PredictionWidgetSettings } = await import("../prediction/prediction-widget-settings");
afterAll(() => mock.restore());

type Panel = (props: OverlayInspectorAppendProps) => ReactElement;

/** What the panel says while the feed gives this answer from Twitch. */
function panel(Settings: Panel, response: object, state: object | null = null, testing = false): string {
  read.mockReturnValue({ response, state, testing, reset: () => {} } as never);
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <Settings item={{ id: "item-1", config: {} } as never} updateItem={() => {}} clipFolders={[]} />
    </TooltipProvider>,
  );
  return html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
}

const ready = { status: "ready", missingScope: false, login: "streamer" };
const poll = { title: "Next game?", endedAt: null, choices: [{ votes: 1200 }, { votes: 34 }] };
const prediction = { title: "Will I win?", endedAt: null, status: "locked", outcomes: [{ points: 1 }, { points: 0 }] };

test.each([
  ["poll", PollWidgetSettings],
  ["prediction", PredictionWidgetSettings],
] as Array<[string, Panel]>)("the %s panel speaks of its own widget", (name, Settings) => {
  expect(panel(Settings, { status: "loading" })).toContain(`Checking for a ${name} on Twitch…`);
  expect(panel(Settings, { status: "failed" })).toContain(`The widget still updates live when you start a ${name}.`);
  expect(panel(Settings, { ...ready, missingScope: true })).toContain(`permission to read your ${name}s.`);
  const idle = panel(Settings, ready);
  expect(idle).toContain(`No ${name} running.`);
  expect(idle).toContain(`Start a ${name} on Twitch`);
});

test("a running poll shows its question and votes", () => {
  const text = panel(PollWidgetSettings, ready, poll);
  expect(text).toContain("On Twitch now Next game? 2 choices · 1,234 votes");
  expect(text).not.toContain("Stay up while locked");
  expect(panel(PollWidgetSettings, ready, { ...poll, endedAt: 1 })).toContain("No poll running.");
});

test("a locked prediction says so, and has its own switch", () => {
  const text = panel(PredictionWidgetSettings, ready, prediction);
  expect(text).toContain("On Twitch now · locked, waiting for your pick Will I win? 2 outcomes · 1 point ");
  expect(text).toContain("Stay up while locked");
});
