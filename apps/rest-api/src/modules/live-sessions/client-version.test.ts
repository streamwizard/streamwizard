import { describe, expect, it } from "bun:test";
import { ANDROID_APP_PRODUCT, clientBuildString, OBS_PLUGIN_PRODUCT, updateRequired } from "./client-version";

const app = (version: string) => `streamwizard-live-android/${version}`;

describe("clientBuildString", () => {
  const build = (userAgent?: string) => clientBuildString(userAgent, ANDROID_APP_PRODUCT);

  it("reads x.y.z after the product's name and ignores the rest", () => {
    expect(build(app("0.10.3"))).toBe("0.10.3");
    expect(build(`foo/1 ${app("2.0.0")} (Linux)`)).toBe("2.0.0");
    for (const suffix of ["-debug", "-rc1", "+debug", "-alpha.4"]) expect(build(app(`1.2.3${suffix}`))).toBe("1.2.3");
  });

  it("is null without the product or a readable version", () => {
    for (const userAgent of [
      undefined,
      "",
      "ktor-client",
      "streamwizard-obs-plugin/9.9.9",
      app(""),
      app("1.2"),
      `x${app("1.2.3")}`,
    ]) {
      expect(build(userAgent)).toBeNull();
    }
  });

  it("never cuts a long part short, and leaves out what an ingest node can't hold", () => {
    for (const version of ["1.2.123456", "123456.0.0", "1.123456.0", "1.2.65536"])
      expect(build(app(version))).toBeNull();
    expect(build(app("1.2.65535"))).toBe("1.2.65535");
  });
});

describe("updateRequired", () => {
  const refused = (minimum: string | undefined, userAgent?: string) =>
    updateRequired(userAgent, ANDROID_APP_PRODUCT, minimum) !== null;

  it("is the 426 body for a build below the minimum, or one that doesn't say what it is", () => {
    for (const userAgent of [undefined, "ktor-client", app("0.1.9"), app("0.0.99")]) {
      expect(updateRequired(userAgent, ANDROID_APP_PRODUCT, "0.2.0")).toEqual({
        error: "Update required",
        message: "Your StreamWizard Live app is too old to go live. Update it and try again.",
        min_version: "0.2.0",
      });
    }
  });

  it("tells an OBS plugin about the plugin, not about the app", () => {
    expect(updateRequired("streamwizard-obs-plugin/0.1.0", OBS_PLUGIN_PRODUCT, "0.2.0")?.message).toContain(
      "plugin for OBS",
    );
    expect(updateRequired("streamwizard-obs-plugin/0.2.0", OBS_PLUGIN_PRODUCT, "0.2.0")).toBeNull();
  });

  it("compares numbers, not text, and counts a pre-release as its release", () => {
    for (const version of ["0.9.0", "0.10.0", "1.0.0"]) expect(refused("0.9.0", app(version))).toBe(false);
    expect(refused("0.10.0", app("0.9.9"))).toBe(true);
    expect(refused("1.0.0", app("0.99.99"))).toBe(true);
    expect(refused("1.0.0", app("1.0.0-rc1"))).toBe(false);
  });

  it("refuses nobody without a minimum", () => {
    expect(refused(undefined)).toBe(false);
    expect(refused("", "ktor-client")).toBe(false);
  });
});
