import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

/** What the recorder was told, in order. */
let steps: string[];
let scrub: ((event: unknown) => unknown) | undefined;
let client: object | undefined;
// Not on top of the real module: outside a browser that one has no replay.
const sdk = {
  getClient: () => client,
  addIntegration: () => steps.push("added"),
  replayIntegration: (options: { beforeAddRecordingEvent: typeof scrub }) => {
    scrub = options.beforeAddRecordingEvent;
    return {
      startBuffering: () => steps.push("start"),
      stop: async ({ flush }: { flush: boolean }) => void steps.push(flush ? "stop and send" : "stop"),
    };
  },
} as unknown as typeof import("@sentry/nextjs");
mock.module("@sentry/nextjs", () => sdk);

let consent: boolean;
spyOn(await import("@repo/posthog"), "hasGrantedConsent").mockImplementation(() => consent);

const realWindow = globalThis.window;
const goTo = (path: string) => {
  globalThis.window = { location: { origin: "https://app.example", href: `https://app.example${path}` } } as never;
};
afterAll(() => {
  mock.restore();
  globalThis.window = realWindow;
});

const PREVIEW = "/preview/abcdefgh12345678";
let replay: typeof import("./sentry-replay");
let load = 0;
beforeEach(async () => {
  consent = true;
  steps = [];
  scrub = undefined;
  client = {};
  // A fresh page load each time: the module remembers its recorder.
  replay = await import(`./sentry-replay?load=${load++}`);
});
const atInit = () => replay.replayIntegrations(sdk, (text) => text.replaceAll(PREVIEW, "/preview/[token]"));

test.each([PREVIEW, `${PREVIEW}/live`, `${PREVIEW}/sharing`])("a page load on %s adds no recorder", (path) => {
  goTo(path);
  expect(atInit()).toEqual([]);
});

test("every other page records, but only with consent", () => {
  goTo("/blog/preview/a-post");
  expect(atInit()).toHaveLength(1);
  consent = false;
  expect(atInit()).toEqual([]);
});

test("accepting cookies on a preview doesn't start it, and the next page does", async () => {
  goTo(PREVIEW);
  await replay.enableSentryReplay();
  expect(steps).toEqual([]);
  goTo("/blog");
  await replay.enableSentryReplay();
  expect(steps).toEqual(["added"]);
});

test("going to a preview stops it at once without sending, and coming back starts it again", async () => {
  goTo("/blog");
  atInit();
  replay.stopReplayBefore("/guides");
  expect(steps).toEqual([]);
  replay.stopReplayBefore(`https://app.example${PREVIEW}/sharing`);
  expect(steps).toEqual(["stop"]);

  goTo(`${PREVIEW}/sharing`);
  await replay.enableSentryReplay();
  expect(steps).toEqual(["stop"]);
  goTo("/blog");
  await replay.enableSentryReplay();
  expect(steps).toEqual(["stop", "start"]);
});

test("a request that was made for a preview is recorded without its token", () => {
  goTo("/blog");
  atInit();
  expect(scrub!({ data: { description: `https://app.example${PREVIEW}?_rsc=1` } })).toEqual({
    data: { description: "https://app.example/preview/[token]?_rsc=1" },
  });
});

test("before Sentry has started it leaves the recorder to the start", async () => {
  client = undefined;
  goTo("/blog");
  await replay.enableSentryReplay();
  expect(steps).toEqual([]);
});
