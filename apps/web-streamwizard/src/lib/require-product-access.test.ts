import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as server from "@repo/supabase/next/server";
import * as tracking from "@/lib/tracking/track";

// The gate in front of every paid page, with the real query on a client that
// answers what the database would.

let answer: { data: unknown; error: unknown };

const realHeaders = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({ ...realHeaders, headers: async () => new Headers() }));
spyOn(server, "createClient").mockResolvedValue({ rpc: async () => answer } as never);
const track = spyOn(tracking, "track");
const { requireProductAccess } = await import("./require-product-access");
afterAll(() => {
  mock.restore();
  mock.module("next/headers", () => realHeaders);
});

beforeEach(() => {
  track.mockReset().mockResolvedValue(undefined);
});

test("lets an account with the product in", async () => {
  answer = { data: [{ can_access: true, can_interact: true, status: "active" }], error: null };
  expect(await requireProductAccess("cloud_obs")).toMatchObject({ canAccess: true, canInteract: true });
});

test("sends an account without it to the upgrade page, and counts that", async () => {
  answer = { data: [], error: null };
  await expect(requireProductAccess("cloud_obs")).rejects.toMatchObject({
    digest: expect.stringContaining("/dashboard/upgrade?feature=cloud_obs"),
  });
  expect(track).toHaveBeenCalledWith("product_gate_hit", { product: "cloud_obs" });
});

test("a plan that can't be read is an error for the error screen, never the upgrade page", async () => {
  const failed = new Error("statement timeout");
  answer = { data: null, error: failed };
  await expect(requireProductAccess("cloud_obs")).rejects.toBe(failed);
  expect(track).not.toHaveBeenCalled();
});
