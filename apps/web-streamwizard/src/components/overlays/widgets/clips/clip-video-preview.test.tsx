import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_CLIPS_WIDGET_CONFIG } from "@repo/ui/components/overlay/types/clips";
import { Window } from "happy-dom";
import { act } from "react";

// The text on a clip (title, maker, game, ...) has to be in front of the video,
// for every clip. The player is the one of the live overlay, so this is about
// both places.

// React looks for a DOM when it is first imported.
const window = new Window({ url: "http://localhost/" });
const scope = globalThis as unknown as Record<string, unknown>;
const GLOBALS = ["window", "document", "navigator", "Node", "Element", "HTMLElement", "CustomEvent", "Event"] as const;
const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
for (const name of GLOBALS) Object.defineProperty(scope, name, { value: name === "window" ? window : window[name], configurable: true, writable: true });
scope.IS_REACT_ACT_ENVIRONMENT = true;

// Every video can be played the moment it is asked to load.
spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(function (this: InstanceType<typeof window.HTMLMediaElement>) {
  queueMicrotask(() => this.dispatchEvent(new window.Event("canplay")));
});
spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

let clips = 0;
spyOn(await import("@/actions/overlays/preview-clips"), "getNextPreviewClip").mockImplementation(async () => {
  clips += 1;
  return {
    status: "clip",
    clip: {
      clipId: `clip-${clips}`,
      broadcasterId: "1",
      title: `Clip ${clips}`,
      creatorName: "Sam",
      gameName: "Tetris",
      createdAtTwitch: "2026-12-01T00:00:00.000Z",
      viewCount: 1,
      durationSec: 30,
    },
    videoUrl: `https://clips.example.com/${clips}.mp4`,
    cursor: null,
  };
});
const { createRoot } = await import("react-dom/client");
const { ClipVideoPreview } = await import("./clip-video-preview");

const root = createRoot(document.body.appendChild(document.createElement("div")));
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

afterAll(async () => {
  await act(async () => root.unmount());
  mock.restore();
  for (const [name, descriptor] of before) {
    if (descriptor) Object.defineProperty(scope, name, descriptor);
    else delete scope[name];
  }
  delete scope.IS_REACT_ACT_ENVIRONMENT;
  await window.happyDOM.close();
});

const videos = () => [...document.querySelectorAll("video")];
const onScreen = () => videos().find((video) => video.style.opacity === "1")!;
const layer = (element: HTMLElement) => Number(element.style.zIndex || 0);

/** The box all fields are in: what sits next to the videos and holds the title. */
function textLayer(title: string) {
  const siblings = [...onScreen().parentElement!.children] as HTMLElement[];
  return siblings.find((element) => element.textContent?.includes(title))!;
}

test("the text is in front of the clip, also once the next clip plays", async () => {
  await act(async () => root.render(<ClipVideoPreview config={DEFAULT_CLIPS_WIDGET_CONFIG} screenScale={1} />));
  await settle();
  const first = onScreen();
  expect(textLayer("Clip 1").textContent).toContain("Tetris");
  for (const video of videos()) expect(layer(textLayer("Clip 1"))).toBeGreaterThan(layer(video));

  await act(async () => void first.dispatchEvent(new Event("ended")));
  await settle();
  expect(onScreen()).not.toBe(first);
  for (const video of videos()) expect(layer(textLayer("Clip 2"))).toBeGreaterThan(layer(video));
});
