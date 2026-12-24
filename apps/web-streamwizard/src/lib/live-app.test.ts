import { describe, expect, it } from "bun:test";
import { assetLinks, certFingerprintsSchema, signInHandover } from "./live-app";

const DEBUG_CERT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(":");
const PLAY_CERT = Array.from({ length: 32 }, () => "AB").join(":");

describe("assetLinks", () => {
  it("names our app and every certificate, the way Android compares them", () => {
    expect(assetLinks(`${DEBUG_CERT}, ${PLAY_CERT}`)).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "com.streamwizard.irl",
          sha256_cert_fingerprints: [DEBUG_CERT.toUpperCase(), PLAY_CERT],
        },
      },
    ]);
  });

  it("is an empty list without a certificate", () => {
    expect(assetLinks(undefined)).toEqual([]);
  });
});

describe("certFingerprintsSchema", () => {
  it("takes one or more whole fingerprints and nothing else", () => {
    expect(certFingerprintsSchema.safeParse(PLAY_CERT).success).toBe(true);
    expect(certFingerprintsSchema.safeParse(`${DEBUG_CERT},${PLAY_CERT}`).success).toBe(true);
    // A SHA-1 fingerprint, one without colons, and a list that ends in a comma.
    for (const wrong of [PLAY_CERT.slice(0, 59), PLAY_CERT.replaceAll(":", ""), `${PLAY_CERT},`]) {
      expect(certFingerprintsSchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe("signInHandover", () => {
  it("hands the code to our package only", () => {
    expect(signInHandover({ code: "0b7f3c1e-1111-4222-8333-444455556666" })).toEqual({
      href: "intent://login-callback?code=0b7f3c1e-1111-4222-8333-444455556666#Intent;scheme=com.streamwizard.irl;package=com.streamwizard.irl;end",
      failed: false,
    });
  });

  it("passes an error on, so the app can say what happened", () => {
    expect(signInHandover({ error: "access_denied", error_description: "The user said no" })).toEqual({
      href: "intent://login-callback?error=access_denied#Intent;scheme=com.streamwizard.irl;package=com.streamwizard.irl;end",
      failed: true,
    });
  });

  it("builds no link from anything that isn't a code or an error", () => {
    expect(signInHandover({})).toBeNull();
    expect(signInHandover({ code: "x#Intent;package=com.other.app;end" })).toBeNull();
    expect(signInHandover({ code: ["a", "b"] })).toBeNull();
    expect(signInHandover({ error: "a&code=b" })).toBeNull();
  });
});
