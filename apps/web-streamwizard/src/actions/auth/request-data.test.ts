import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import * as admin from "@repo/supabase/next/admin";
import * as dataExport from "@repo/supabase/queries/users/data-export";
import * as auth from "@/lib/auth";
import * as tracking from "@/lib/tracking/track";

// "Download my data" reads with the service role, so whose data it is comes
// from the ids this action passes on.

const user = { id: "11111111-0000-4000-8000-000000000041" };
const ME = { userId: user.id, broadcasterId: "1001" };
const FILE = { profile: { name: "Streamer" }, clips: [{ id: "clip-1" }] };
const TEN_MINUTES = 10 * 60_000;
const serviceRole = {} as ReturnType<typeof admin.createAdminClient>;

const signedIn = spyOn(auth, "tryAuthContext");
const exportData = spyOn(dataExport, "exportUserData");
const track = spyOn(tracking, "track");
const report = spyOn(sentry, "reportError");
spyOn(admin, "createAdminClient").mockReturnValue(serviceRole);
afterAll(() => {
  setSystemTime();
  mock.restore();
});

const { requestUserData } = await import("./request-data");

let now = Date.now();
beforeEach(() => {
  // The limit on requests starts again for every test.
  setSystemTime((now += TEN_MINUTES));
  signedIn.mockReset().mockResolvedValue({ user, broadcasterId: ME.broadcasterId, supabase: {} } as never);
  exportData.mockReset().mockResolvedValue(FILE);
  track.mockReset().mockResolvedValue(undefined);
  report.mockReset().mockReturnValue(undefined);
});

describe("requestUserData", () => {
  test("gives the signed-in user their own data", async () => {
    expect(await requestUserData()).toEqual({ data: FILE, error: null });
    expect(exportData.mock.calls).toEqual([[serviceRole, ME]]);
    expect(track.mock.calls).toEqual([["data_export_requested", {}, user as never]]);
  });

  test("takes nobody's id from the request", async () => {
    const request = requestUserData as (...input: unknown[]) => ReturnType<typeof requestUserData>;
    await request({ userId: "11111111-0000-4000-8000-000000000042", broadcasterId: "2002" });
    expect(exportData.mock.calls).toEqual([[serviceRole, ME]]);
  });

  test("reads nothing when nobody is signed in", async () => {
    signedIn.mockResolvedValue(null);
    expect(await requestUserData()).toEqual({ data: null, error: "Unauthorized" });
    expect(exportData).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  test("a failed export gives no file, says so in our own words and is reported", async () => {
    const failure = new Error('data export query failed for "clips" at offset 500');
    exportData.mockRejectedValue(failure);
    expect(await requestUserData()).toEqual({
      data: null,
      error: "Failed to retrieve your data. Please try again.",
    });
    expect(report.mock.calls.map(([error]) => error)).toEqual([failure]);
    expect(track.mock.calls.map(([event]) => event)).toEqual(["action_failed"]);
  });

  test("a fourth time within ten minutes reads nothing, and says when to come back", async () => {
    for (let n = 0; n < 3; n++) expect((await requestUserData()).error).toBeNull();
    setSystemTime(now + TEN_MINUTES - 1);
    expect(await requestUserData()).toEqual({
      data: null,
      error: "You asked for your data a few times just now. Try again in 10 minutes.",
    });
    expect(exportData).toHaveBeenCalledTimes(3);

    // Nobody waits for someone else, and nobody waits longer than ten minutes.
    signedIn.mockResolvedValue({ user: { id: "11111111-0000-4000-8000-000000000043" }, broadcasterId: "3003" } as never);
    expect((await requestUserData()).error).toBeNull();
    signedIn.mockResolvedValue({ user, broadcasterId: ME.broadcasterId } as never);
    setSystemTime(now + TEN_MINUTES);
    expect(await requestUserData()).toEqual({ data: FILE, error: null });
  });
});
