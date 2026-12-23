import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

const realSonner = { ...(await import("sonner")) };
const shown: string[] = [];
mock.module("sonner", () => ({
  ...realSonner,
  toast: { ...realSonner.toast, error: (text: string) => shown.push(text) },
}));
const send = spyOn(await import("@/actions/overlays/test-alert"), "sendTestEventToOverlay");

const { fireDemoEvent } = await import("./demo-fire");

const fireLive = () =>
  fireDemoEvent({ type: "channel.follow" }, { mode: "live", sceneId: "scene-1", emitLocal: () => {} });

beforeEach(() => {
  shown.length = 0;
});
afterAll(() => {
  mock.restore();
  mock.module("sonner", () => realSonner);
});

test("a delivered live event answers true", async () => {
  send.mockResolvedValueOnce({ ok: true });
  expect(await fireLive()).toBe(true);
  expect(shown).toEqual([]);
});

test("a refused live event answers false with the server's reason", async () => {
  send.mockResolvedValueOnce({ ok: false, error: "Slow down" });
  expect(await fireLive()).toBe(false);
  expect(shown).toEqual(["Slow down"]);
});

test("a live event whose request gets no answer answers false instead of throwing", async () => {
  send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await fireLive()).toBe(false);
  expect(shown).toHaveLength(1);
});
