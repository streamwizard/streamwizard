import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { ANDROID_APP_PRODUCT, APP_UPDATE_MESSAGE, clientBuild, refuseOldClient } from "@/modules/live-sessions/client-version";

// The minimum-build gate (SWIRL-149) on its own; the two create routes'
// wiring is in sessions.test.ts and obs-plugin/sessions.test.ts.

describe("clientBuild", () => {
  it("reads x.y.z after the product's token and ignores the rest", () => {
    expect(clientBuild("streamwizard-live-android/0.10.3", ANDROID_APP_PRODUCT)).toEqual([0, 10, 3]);
    expect(clientBuild("streamwizard-live-android/1.2.3-debug", ANDROID_APP_PRODUCT)).toEqual([1, 2, 3]);
    expect(clientBuild("foo/1 streamwizard-live-android/2.0.0 (Linux)", ANDROID_APP_PRODUCT)).toEqual([2, 0, 0]);
  });

  it("is 0.0.0 without the product's token or a readable version", () => {
    for (const ua of [undefined, "", "ktor-client", "streamwizard-obs-plugin/9.9.9", "streamwizard-live-android/", "streamwizard-live-android/1.2", "xstreamwizard-live-android/1.2.3"]) {
      expect(clientBuild(ua, ANDROID_APP_PRODUCT)).toEqual([0, 0, 0]);
    }
  });

  it("never cuts a part longer than 5 digits short", () => {
    for (const ua of ["streamwizard-live-android/1.2.123456", "streamwizard-live-android/123456.0.0", "streamwizard-live-android/1.123456.0"]) {
      expect(clientBuild(ua, ANDROID_APP_PRODUCT)).toEqual([0, 0, 0]);
    }
    expect(clientBuild("streamwizard-live-android/1.2.12345", ANDROID_APP_PRODUCT)).toEqual([1, 2, 12345]);
  });

  it("counts a pre-release or build suffix as its release", () => {
    for (const v of ["1.2.3-rc1", "1.2.3+debug", "1.2.3-alpha.4"]) {
      expect(clientBuild(`streamwizard-live-android/${v}`, ANDROID_APP_PRODUCT)).toEqual([1, 2, 3]);
    }
  });
});

describe("refuseOldClient", () => {
  const call = (minimum: string | undefined, ua?: string) => {
    const app = new Hono();
    app.post("/", (c) => refuseOldClient(c, ANDROID_APP_PRODUCT, minimum, APP_UPDATE_MESSAGE) ?? c.body(null, 201));
    return app.request("/", { method: "POST", headers: ua ? { "User-Agent": ua } : {} });
  };

  it("refuses a build below the minimum with 426 and the please-update message", async () => {
    for (const ua of [undefined, "streamwizard-live-android/0.1.9", "streamwizard-live-android/0.0.99"]) {
      const res = await call("0.2.0", ua);
      expect(res.status).toBe(426);
      expect(await res.json()).toEqual({ error: "Update required", message: APP_UPDATE_MESSAGE, min_version: "0.2.0" });
    }
  });

  it("lets the minimum and newer builds through, numerically (0.10 > 0.9)", async () => {
    for (const ua of ["streamwizard-live-android/0.9.0", "streamwizard-live-android/0.10.0", "streamwizard-live-android/1.0.0"]) {
      expect((await call("0.9.0", ua)).status).toBe(201);
    }
    expect((await call("0.10.0", "streamwizard-live-android/0.9.9")).status).toBe(426);
    // A pre-release of the minimum is let through as the minimum itself.
    expect((await call("1.0.0", "streamwizard-live-android/1.0.0-rc1")).status).toBe(201);
  });

  it("never refuses without a minimum", async () => {
    expect((await call(undefined)).status).toBe(201);
    expect((await call("", "ktor-client")).status).toBe(201);
  });
});
