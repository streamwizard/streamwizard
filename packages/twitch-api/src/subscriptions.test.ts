import { describe, expect, test } from "bun:test";
import type { AxiosInstance } from "axios";
import { TwitchSubscriptionsClient } from "./subscriptions";

/** The client with a fake Helix behind it. */
class FakeHelix extends TwitchSubscriptionsClient {
  constructor(private readonly reply: () => Promise<{ data: unknown }>) {
    super("12345");
  }
  protected override clientApi(): AxiosInstance {
    return { get: this.reply } as unknown as AxiosInstance;
  }
}

const refused = (status: number) => async () => Promise.reject(Object.assign(new Error(String(status)), { isAxiosError: true, response: { status } }));

describe("getViewerSubscriptionTier", () => {
  test("the tier, or null when they aren't subscribed", async () => {
    expect(await new FakeHelix(async () => ({ data: { data: [{ tier: "2000" }] } })).getViewerSubscriptionTier("67890")).toBe("2000");
    expect(await new FakeHelix(async () => ({ data: { data: [] } })).getViewerSubscriptionTier("67890")).toBeNull();
  });

  test("on a channel that isn't Affiliate or Partner nobody is subscribed; any other failure throws", async () => {
    expect(await new FakeHelix(refused(400)).getViewerSubscriptionTier("67890")).toBeNull();
    await expect(new FakeHelix(refused(503)).getViewerSubscriptionTier("67890")).rejects.toThrow("503");
  });
});
