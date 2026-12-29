import { describe, expect, test } from "bun:test";
import { createClipHandler } from "./clip";
import { lookupViewerByNameHandler, lookupViewerHandler } from "./lookup-viewer";
import { cancelRaidHandler, startRaidHandler } from "./raid";
import { BROADCASTER, ctx, httpError, scope, servicesWith } from "./test-kit";

describe("clip step", () => {
  test("clips with the filled-in title and length, and gives the clip link", async () => {
    const calls: unknown[] = [];
    const services = servicesWith({ clips: { createClip: async (p: unknown) => (calls.push(p), { data: [{ id: "Clip1", edit_url: "" }] }) } });
    const result = await createClipHandler.run({ config: { title: "Raid by {{ event.from.name }}", seconds: 30 }, scope, ctx, services });
    expect(calls).toEqual([{ title: "Raid by SampleViewer", duration: 30 }]);
    expect(result).toMatchObject({ ok: true, outputs: { clipId: "Clip1", clipUrl: "https://clips.twitch.tv/Clip1" } });
  });

  test("offline is a skip that says why", async () => {
    const services = servicesWith({ clips: { createClip: async () => Promise.reject(httpError(404)) } });
    expect(await createClipHandler.run({ config: { title: "", seconds: 30 }, scope, ctx, services })).toEqual({
      skip: "Clips only work while you're live.",
      note: "clip_not_live",
    });
  });
});

describe("raid steps", () => {
  test("raids the person from the event, or a typed channel name looked up first", async () => {
    const raided: string[] = [];
    const services = servicesWith({
      raids: { startRaid: async (id: string) => (raided.push(id), {}) },
      search: { lookupUserByLogin: async (login: string) => (login === "somechannel" ? { id: "999" } : undefined) },
    });
    await startRaidHandler.run({ config: { to: "{{ event.from.id }}" }, scope, ctx, services });
    await startRaidHandler.run({ config: { to: "@Some Channel" }, scope, ctx, services });
    expect(raided).toEqual(["67890", "999"]);
    expect(await startRaidHandler.run({ config: { to: "nobody_here" }, scope, ctx, services })).toEqual({ skip: "There's no Twitch channel called nobody_here." });
  });

  test("an inserted display name in another script raids the right account", async () => {
    const raided: string[] = [];
    const services = servicesWith({ raids: { startRaid: async (id: string) => (raided.push(id), {}) } });
    const japanese = { ...scope, event: { ...scope.event, from: { id: "4242", login: "sakura_ch", name: "さくら" } } };
    expect(await startRaidHandler.run({ config: { to: "{{ event.from.name }}" }, scope: japanese, ctx, services })).toMatchObject({ ok: true });
    expect(raided).toEqual(["4242"]);
  });

  test("never yourself; nothing to cancel is a skip", async () => {
    const self = await startRaidHandler.run({ config: { to: BROADCASTER }, scope, ctx, services: servicesWith({}) });
    expect(self).toEqual({ skip: "You can't raid your own channel." });
    const none = await cancelRaidHandler.run({ config: {}, scope, ctx, services: servicesWith({ raids: { cancelRaid: async () => Promise.reject(httpError(404)) } }) });
    expect(none).toEqual({ skip: "There was no raid counting down." });
  });
});

describe("look up a viewer", () => {
  test("account age, follow and sub tier for later checks", async () => {
    const day = 24 * 60 * 60 * 1000;
    const services = servicesWith({
      search: { lookupUser: async () => ({ id: "67890", login: "sampleviewer", display_name: "SampleViewer", created_at: new Date(Date.now() - 400 * day).toISOString() }) },
      followers: { getFollowInfo: async () => ({ followed_at: new Date(Date.now() - 30 * day).toISOString() }) },
      subscriptions: { getViewerSubscriptionTier: async () => "2000" },
      channels: { getChannelInformation: async (id: string) => (id === "67890" ? { game_name: "Minecraft" } : undefined) },
    });
    const result = await lookupViewerHandler.run({ config: { userId: "{{ event.from.id }}" }, scope, ctx, services });
    expect(result).toMatchObject({
      ok: true,
      outputs: { id: "67890", name: "SampleViewer", accountAge: "1 year, 1 month", accountAgeDays: 400, follows: true, followTime: "1 month", followDays: 30, subTier: "2", isSubscriber: true, lastGame: "Minecraft", channelLink: "https://twitch.tv/sampleviewer" },
    });
  });

  test("not following and not subscribed reads as no, not as an error", async () => {
    const services = servicesWith({
      search: { lookupUser: async () => ({ id: "67890", login: "sampleviewer", display_name: "SampleViewer", created_at: new Date().toISOString() }) },
      followers: { getFollowInfo: async () => null },
      subscriptions: { getViewerSubscriptionTier: async () => null },
      channels: { getChannelInformation: async () => ({ game_name: "" }) },
    });
    const result = await lookupViewerHandler.run({ config: { userId: "67890" }, scope, ctx, services });
    expect(result).toMatchObject({ outputs: { follows: false, followTime: "", followDays: 0, subTier: "", isSubscriber: false, lastGame: "" } });
  });

  test("the other facts still count when Twitch doesn't say their last game", async () => {
    const services = servicesWith({
      search: { lookupUser: async () => ({ id: "67890", login: "sampleviewer", display_name: "SampleViewer", created_at: new Date().toISOString() }) },
      followers: { getFollowInfo: async () => null },
      subscriptions: { getViewerSubscriptionTier: async () => null },
      channels: { getChannelInformation: async () => Promise.reject(httpError(503)) },
    });
    const result = await lookupViewerHandler.run({ config: { userId: "67890" }, scope, ctx, services });
    expect(result).toMatchObject({ ok: true, outputs: { name: "SampleViewer", lastGame: "" } });
  });

  test("by name: with or without @, any capitals, and only the first word", async () => {
    const asked: string[] = [];
    const services = servicesWith({
      search: {
        lookupUserByLogin: async (login: string) => (asked.push(login), login === "sampleviewer" ? { id: "67890" } : undefined),
        lookupUser: async () => ({ id: "67890", login: "sampleviewer", display_name: "SampleViewer", created_at: new Date().toISOString() }),
      },
      followers: { getFollowInfo: async () => null },
      subscriptions: { getViewerSubscriptionTier: async () => null },
      channels: { getChannelInformation: async () => undefined },
    });
    const lookUp = (text: string) => lookupViewerByNameHandler.run({ config: { name: "{{ event.text }}" }, scope: { event: { text }, steps: {} }, ctx, services });
    for (const text of ["@SampleViewer", "sampleviewer", "@SampleViewer go follow!"]) {
      expect(await lookUp(text)).toMatchObject({ ok: true, outputs: { name: "SampleViewer" } });
    }
    expect(asked).toEqual(["sampleviewer", "sampleviewer", "sampleviewer"]);
    expect(await lookUp("@nobody_here")).toEqual({ skip: "There's no Twitch account called nobody_here." });
    expect(await lookUp("")).toEqual({ skip: "There was no Twitch name to look up." });
  });

  test("a follow check that fails is tried again, not read as no", async () => {
    const services = servicesWith({
      search: { lookupUser: async () => ({ id: "67890", login: "sampleviewer", display_name: "SampleViewer", created_at: new Date().toISOString() }) },
      followers: { getFollowInfo: async () => Promise.reject(httpError(503)) },
      subscriptions: { getViewerSubscriptionTier: async () => null },
      channels: { getChannelInformation: async () => ({ game_name: "" }) },
    });
    await expect(lookupViewerHandler.run({ config: { userId: "67890" }, scope, ctx, services })).rejects.toMatchObject({ retryable: true });
  });
});
