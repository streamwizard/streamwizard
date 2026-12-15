import { describe, expect, it } from "bun:test";
import {
  decodeSignupSource,
  encodeSignupSource,
  signupChannel,
  signupSourceProps,
} from "@/lib/tracking/signup-attribution";
import { type SignupSource, signupSourceSchema } from "@/schemas/auth";

const base: SignupSource = { referrer: null, landing_path: "/" };

describe("signupChannel", () => {
  it("sorts referrers by host", () => {
    expect(signupChannel({ ...base, referrer: "www.google.com" })).toBe("search");
    expect(signupChannel({ ...base, referrer: "www.google.co.uk" })).toBe("search");
    expect(signupChannel({ ...base, referrer: "search.brave.com" })).toBe("search");
    expect(signupChannel({ ...base, referrer: "chatgpt.com" })).toBe("ai");
    expect(signupChannel({ ...base, referrer: "gemini.google.com" })).toBe("ai");
    expect(signupChannel({ ...base, referrer: "www.tiktok.com" })).toBe("social");
    expect(signupChannel({ ...base, referrer: "old.reddit.com" })).toBe("social");
    expect(signupChannel({ ...base, referrer: "github.com" })).toBe("referral");
  });

  it("does not take a look-alike host for a known one", () => {
    expect(signupChannel({ ...base, referrer: "notx.com" })).toBe("referral");
    expect(signupChannel({ ...base, referrer: "fakegoogle.example" })).toBe("referral");
  });

  it("lets the UTM medium win over the referrer", () => {
    expect(signupChannel({ ...base, referrer: "www.google.com", utm_medium: "cpc" })).toBe("paid");
    expect(signupChannel({ ...base, referrer: "www.instagram.com", utm_medium: "paid_social" })).toBe("paid");
    expect(signupChannel({ ...base, utm_medium: "email" })).toBe("email");
    expect(signupChannel({ ...base, utm_medium: "social" })).toBe("social");
  });

  it("falls back to utm_source, then direct", () => {
    expect(signupChannel({ ...base, utm_source: "tiktok" })).toBe("social");
    expect(signupChannel({ ...base, utm_source: "google" })).toBe("search");
    expect(signupChannel({ ...base, utm_source: "partner_stream" })).toBe("campaign");
    expect(signupChannel(base)).toBe("direct");
  });
});

describe("signupSourceSchema", () => {
  it("drops a bad field without losing the rest", () => {
    const parsed = signupSourceSchema.parse({
      referrer: "not a host",
      landing_path: "/guides/srt-vs-srtla-vs-rtmp",
      utm_source: "newsletter",
      utm_content: "someone@example.com",
      utm_campaign: "x".repeat(101),
      cta: "Bad CTA!",
      extra: "dropped",
    });
    expect(parsed).toEqual({ referrer: null, landing_path: "/guides/srt-vs-srtla-vs-rtmp", utm_source: "newsletter" });
  });

  it("masks preview paths and refuses paths that aren't ours", () => {
    expect(signupSourceSchema.parse({ referrer: null, landing_path: "/preview/abcdefgh123" }).landing_path).toBe(
      "/preview/[token]",
    );
    expect(signupSourceSchema.parse({ referrer: null, landing_path: "https://evil.example/" }).landing_path).toBe("/");
  });
});

describe("encode / decode", () => {
  it("round-trips a source", () => {
    const source: SignupSource = { referrer: "www.google.com", landing_path: "/pricing", cta: "pricing_free", utm_source: "google" };
    expect(decodeSignupSource(encodeSignupSource(source))).toEqual(source);
  });

  it("returns null for anything else", () => {
    expect(decodeSignupSource(null)).toBeNull();
    expect(decodeSignupSource("not-base64-json")).toBeNull();
    expect(decodeSignupSource(Buffer.from("[1,2]").toString("base64url"))).toBeNull();
    expect(decodeSignupSource("a".repeat(5000))).toBeNull();
  });
});

describe("signupSourceProps", () => {
  it("carries only what is set", () => {
    expect(signupSourceProps({ referrer: "chatgpt.com", landing_path: "/", cta: "landing_hero" })).toEqual({
      signup_channel: "ai",
      signup_referrer: "chatgpt.com",
      signup_landing_path: "/",
      signup_cta: "landing_hero",
    });
  });
});
