import { describe, expect, it } from "bun:test";
import { envSchema } from "@/schemas/env";
import { newSessionSecret, newWireId, parseWireId } from "@/modules/live-sessions/credentials";
import { createLiveSessionSchema } from "@/modules/live-sessions/schemas";

describe("wire ids", () => {
  it("accepts 16 lowercase hex characters, refuses everything else", () => {
    expect(parseWireId("9f3c2a71e04b5d18")).toBe("9f3c2a71e04b5d18");
    for (const bad of [undefined, "", "0000000000000000", "9F3C2A71E04B5D18", "9f3c2a71e04b5d1", "9f3c2a71e04b5d180", "9f3c2a71e04b5d1g", " 9f3c2a71e04b5d1"]) {
      expect(parseWireId(bad)).toBeNull();
    }
  });

  it("new ids parse and differ", () => {
    const ids = new Set(Array.from({ length: 1000 }, newWireId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(parseWireId(id)).toBe(id);
  });

  it("new secrets are 32 bytes as unpadded base64url", () => {
    const secret = newSessionSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
  });
});

const ID = "4e440000-0000-4000-8000-0000000000a1";

describe("createLiveSessionSchema", () => {
  it("takes an optional key id (uuid), strips other keys, the old raw stream_key among them", () => {
    expect(createLiveSessionSchema.parse({})).toEqual({});
    expect(createLiveSessionSchema.parse({ stream_key_id: ID, stream_key: "sk-raw", user_id: "someone-else" })).toEqual({ stream_key_id: ID });
    for (const bad of [null, { stream_key_id: "" }, { stream_key_id: "sk-raw" }, { stream_key_id: 1 }, { stream_key_id: null }]) {
      expect(createLiveSessionSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("takes an optional region slug of 1..32 lowercase letters, digits and dashes", () => {
    expect(createLiveSessionSchema.parse({})).toEqual({});
    expect(createLiveSessionSchema.parse({ region: "eu-west" })).toEqual({ region: "eu-west" });
    expect(createLiveSessionSchema.safeParse({ region: "a".repeat(32) }).success).toBe(true);
    for (const region of ["", "a".repeat(33), "EU-West", "eu_west", "eu west", "eu.west", 7, null]) {
      expect(createLiveSessionSchema.safeParse({ region }).success).toBe(false);
    }
  });

  it("takes an optional whole latency_ms from 800 to 10000", () => {
    expect(createLiveSessionSchema.parse({}).latency_ms).toBeUndefined();
    for (const ms of [800, 5000, 10000]) {
      expect(createLiveSessionSchema.parse({ latency_ms: ms }).latency_ms).toBe(ms);
    }
    for (const latency_ms of [799, 10001, 2000.5, "2000", null, Number.NaN, Infinity]) {
      expect(createLiveSessionSchema.safeParse({ latency_ms }).success).toBe(false);
    }
  });

  it("takes an optional whole latency_max_ms from 800 to 10000, not below latency_ms (SWIRL-393)", () => {
    expect(createLiveSessionSchema.parse({})).not.toHaveProperty("latency_max_ms");
    for (const ms of [800, 5000, 10000]) {
      expect(createLiveSessionSchema.parse({ latency_max_ms: ms }).latency_max_ms).toBe(ms);
    }
    expect(createLiveSessionSchema.parse({ latency_ms: 2000, latency_max_ms: 2000 })).toEqual({ latency_ms: 2000, latency_max_ms: 2000 });
    for (const latency_max_ms of [799, 10001, 5000.5, "5000", null, Number.NaN, Infinity]) {
      expect(createLiveSessionSchema.safeParse({ latency_max_ms }).success).toBe(false);
    }
    const below = createLiveSessionSchema.safeParse({ latency_ms: 3000, latency_max_ms: 2999 });
    expect(below.success).toBe(false);
    expect(below.error?.issues.map((issue) => issue.path[0])).toEqual(["latency_max_ms"]);
  });
});

const base = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_PUBLIC_KEY: "public",
  SUPABASE_SECRET_KEY: "secret",
  TOKEN_ENCRYPTION_KEY: "key",
  TWITCH_CLIENT_ID: "id",
  TWITCH_CLIENT_SECRET: "secret",
  TWITCH_WEBHOOK_SECRET: "secret",
  STREAMWIZARD_API_URL: "http://localhost:8080",
  OBS_S3_ACCESS_KEY: "a",
  OBS_S3_BUCKET: "b",
  OBS_S3_ENDPOINT: "http://localhost:9000",
  OBS_S3_REGION: "r",
  OBS_S3_SECRET_KEY: "s",
  TAILSCALE_OAUTH_CLIENT_ID: "c",
  TAILSCALE_OAUTH_CLIENT_SECRET: "s",
};

describe("LIVE_INGEST_ENDPOINTS", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_INGEST_ENDPOINTS: value });

  it("unset or empty means no endpoints", () => {
    expect(parse(undefined).data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
    expect(parse("").data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
    expect(parse("[]").data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
  });

  it("parses a JSON array of host and port", () => {
    expect(parse('[{"host":"192.168.1.20","port":7000},{"host":"ingest.example.test","port":7001}]').data?.LIVE_INGEST_ENDPOINTS).toEqual([
      { host: "192.168.1.20", port: 7000 },
      { host: "ingest.example.test", port: 7001 },
    ]);
  });

  it("a malformed value stops boot", () => {
    for (const bad of ["not json", '{"host":"a","port":1}', '[{"host":"","port":7000}]', '[{"host":"a","port":0}]', '[{"host":"a","port":70000}]', '[{"host":"a","port":"7000"}]']) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_LATENCY_MS", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_LATENCY_MS: value });

  it("unset or empty means the 2000 ms default", () => {
    expect(parse(undefined).data?.LIVE_LATENCY_MS).toBe(2000);
    expect(parse("").data?.LIVE_LATENCY_MS).toBe(2000);
    expect(parse("  ").data?.LIVE_LATENCY_MS).toBe(2000);
  });

  it("takes whole milliseconds from 800 to LIVE_MAX_LATENCY_MS (default 5000)", () => {
    for (const [raw, ms] of [["800", 800], ["4000", 4000], ["5000", 5000], [" 1500 ", 1500]] as const) {
      expect(parse(raw).data?.LIVE_LATENCY_MS).toBe(ms);
    }
  });

  it("anything else stops boot, never clamped", () => {
    for (const bad of ["799", "5001", "0", "-1", "2000.5", "2e3", "2s", "abc", "100000"]) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_MAX_LATENCY_MS", () => {
  const parse = (max?: string, latency?: string) => envSchema.safeParse({ ...base, LIVE_MAX_LATENCY_MS: max, LIVE_LATENCY_MS: latency });

  it("unset or empty means 5000, the limit of ingest builds before SWIRL-374", () => {
    expect(parse(undefined).data?.LIVE_MAX_LATENCY_MS).toBe(5000);
    expect(parse(" ").data?.LIVE_MAX_LATENCY_MS).toBe(5000);
  });

  it("takes whole milliseconds from 800 to 10000", () => {
    expect(parse("10000", "5000").data).toMatchObject({ LIVE_MAX_LATENCY_MS: 10000, LIVE_LATENCY_MS: 5000 });
    expect(parse("800", "800").data).toMatchObject({ LIVE_MAX_LATENCY_MS: 800, LIVE_LATENCY_MS: 800 });
    for (const bad of ["799", "10001", "5000.5", "abc"]) {
      expect(parse(bad).success).toBe(false);
    }
  });

  it("LIVE_LATENCY_MS above it stops boot", () => {
    expect(parse("3000", "3001").success).toBe(false);
    expect(parse("1500").success).toBe(false); // the 2000 default is over it
  });

  it("LIVE_LATENCY_MS stays at most 5000 even with a higher LIVE_MAX_LATENCY_MS: old apps refuse more", () => {
    for (const latency of ["5001", "8000", "10000"]) {
      expect(parse("10000", latency).success).toBe(false);
    }
  });
});

describe("LIVE_SESSION_LIFETIME_S", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_SESSION_LIFETIME_S: value });

  it("unset or empty means the 86400 s (24 h) default", () => {
    expect(parse(undefined).data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
    expect(parse("").data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
    expect(parse("  ").data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
  });

  it("takes whole seconds from 60 to 86400", () => {
    for (const [raw, seconds] of [["60", 60], ["3600", 3600], ["86400", 86400], [" 600 ", 600], ["00060", 60]] as const) {
      expect(parse(raw).data?.LIVE_SESSION_LIFETIME_S).toBe(seconds);
    }
  });

  it("anything else stops boot, never clamped", () => {
    for (const bad of ["59", "86401", "0", "-60", "600.5", "6e2", "10m", "abc", "100000", "999999"]) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_PLUGIN_* (OBS plugin sessions)", () => {
  const parse = (extra: Record<string, string | undefined>) => envSchema.safeParse({ ...base, ...extra });

  it("defaults: no endpoints, 300 ms, 86400 s, apart from the phone's settings", () => {
    const env = parse({ LIVE_INGEST_ENDPOINTS: '[{"host":"192.168.1.20","port":7000}]', LIVE_LATENCY_MS: "4000", LIVE_SESSION_LIFETIME_S: "600" }).data;
    expect(env?.LIVE_PLUGIN_INGEST_ENDPOINTS).toEqual([]);
    expect(env?.LIVE_PLUGIN_LATENCY_MS).toBe(300);
    expect(env?.LIVE_PLUGIN_SESSION_LIFETIME_S).toBe(86400);
    expect(parse({ LIVE_PLUGIN_LATENCY_MS: " ", LIVE_PLUGIN_SESSION_LIFETIME_S: "" }).data?.LIVE_PLUGIN_LATENCY_MS).toBe(300);
  });

  it("LIVE_PLUGIN_INGEST_ENDPOINTS takes a JSON array of host and port, else boot stops", () => {
    expect(parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: '[{"host":"ingest.example.test","port":7001}]' }).data?.LIVE_PLUGIN_INGEST_ENDPOINTS).toEqual([
      { host: "ingest.example.test", port: 7001 },
    ]);
    for (const bad of ["ingest.example.test:7001", "{}", '[{"host":"a"}]', '[{"host":"a","port":0}]', '[{"host":"a","port":70000}]']) {
      expect(parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: bad }).success).toBe(false);
    }
  });

  it("LIVE_PLUGIN_LATENCY_MS takes whole milliseconds from 100 to 2000, never clamped", () => {
    for (const [raw, ms] of [["100", 100], ["300", 300], ["2000", 2000], [" 450 ", 450]] as const) {
      expect(parse({ LIVE_PLUGIN_LATENCY_MS: raw }).data?.LIVE_PLUGIN_LATENCY_MS).toBe(ms);
    }
    for (const bad of ["99", "2001", "0", "-1", "300.5", "3e2", "300ms", "abc"]) {
      expect(parse({ LIVE_PLUGIN_LATENCY_MS: bad }).success).toBe(false);
    }
  });

  it("LIVE_PLUGIN_SESSION_LIFETIME_S takes whole seconds from 60 to 86400, never clamped", () => {
    for (const [raw, seconds] of [["60", 60], ["3600", 3600], ["86400", 86400]] as const) {
      expect(parse({ LIVE_PLUGIN_SESSION_LIFETIME_S: raw }).data?.LIVE_PLUGIN_SESSION_LIFETIME_S).toBe(seconds);
    }
    for (const bad of ["59", "86401", "0", "-60", "600.5", "10m", "999999"]) {
      expect(parse({ LIVE_PLUGIN_SESSION_LIFETIME_S: bad }).success).toBe(false);
    }
  });
});

describe("LIVE_MIN_APP_VERSION and LIVE_PLUGIN_MIN_VERSION (SWIRL-149)", () => {
  const parse = (extra: Record<string, string | undefined>) => envSchema.safeParse({ ...base, ...extra });

  it("unset or blank is no minimum; x.y.z is kept, trimmed", () => {
    expect(parse({}).data?.LIVE_MIN_APP_VERSION).toBeUndefined();
    expect(parse({ LIVE_PLUGIN_MIN_VERSION: " " }).data?.LIVE_PLUGIN_MIN_VERSION).toBeUndefined();
    expect(parse({ LIVE_MIN_APP_VERSION: " 0.2.0 " }).data?.LIVE_MIN_APP_VERSION).toBe("0.2.0");
    expect(parse({ LIVE_PLUGIN_MIN_VERSION: "1.10.3" }).data?.LIVE_PLUGIN_MIN_VERSION).toBe("1.10.3");
  });

  it("anything but x.y.z stops boot", () => {
    for (const bad of ["1", "1.2", "v1.2.3", "1.2.3-rc1", "1.2.x", "123456.0.0"]) {
      expect(parse({ LIVE_MIN_APP_VERSION: bad }).success).toBe(false);
      expect(parse({ LIVE_PLUGIN_MIN_VERSION: bad }).success).toBe(false);
    }
  });
});
