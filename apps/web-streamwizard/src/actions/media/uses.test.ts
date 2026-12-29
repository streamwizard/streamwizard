import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as useQueries from "@repo/supabase/queries/assets/uses";
import * as auth from "@/lib/auth";

// The lookup runs with the service role, so it always gets the signed-in
// account's own id, whatever the browser sends.

const USER = "0e0e0000-0000-4000-8000-000000000041";
const ASSET = "a55e0000-0000-4000-8000-000000000041";
const SERVICE = { service: true } as never;

const signedIn = spyOn(auth, "tryAuthContext");
const list = spyOn(useQueries, "listAssetUses");
const report = spyOn(sentry, "reportError");
spyOn(admin, "createAdminClient").mockReturnValue(SERVICE);
afterAll(() => mock.restore());

const { findMediaUses } = await import("./uses");

beforeEach(() => {
  signedIn.mockReset().mockResolvedValue({ user: { id: USER } } as never);
  report.mockReset().mockReturnValue(undefined);
  list.mockReset().mockResolvedValue([]);
});

test("nobody signed in hears nothing", async () => {
  signedIn.mockResolvedValue(null);
  expect(await findMediaUses({ assetIds: [ASSET] })).toEqual({ data: null, error: "Unauthorized" });
  expect(list).not.toHaveBeenCalled();
});

test("looks only in what the signed-in account made", async () => {
  list.mockResolvedValue([{ kind: "overlay", id: "o1", name: "Main", guild_id: null, server_name: null, asset_ids: [ASSET] }]);
  const answer = await findMediaUses({ assetIds: [ASSET], userId: "someone else" } as never);
  expect(list.mock.calls).toEqual([[SERVICE, { userId: USER, assetIds: [ASSET] }]]);
  expect(answer).toEqual({
    data: [{ kind: "overlay", name: "Main", href: "/dashboard/overlays/o1/edit", assetIds: [ASSET] }],
    error: null,
  });
});

test("refuses ids that aren't ids, none, and too many", async () => {
  for (const assetIds of [["nope"], [], Array(101).fill(ASSET)]) {
    expect((await findMediaUses({ assetIds })).data).toBeNull();
  }
  expect(list).not.toHaveBeenCalled();
});

test("a failed lookup is not 'used nowhere', and keeps the details to itself", async () => {
  list.mockRejectedValue(new Error("relation secret_table"));
  expect(await findMediaUses({ assetIds: [ASSET] })).toEqual({ data: null, error: "Couldn't check where it's used." });
  expect(report).toHaveBeenCalled();
});
