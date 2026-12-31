import { describe, expect, test } from "bun:test";
import { envSchema } from "@/schemas/env";

/** The settings rest-api can't start without. */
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

test("every LIVE_* setting is optional", () => {
  expect(envSchema.parse(base)).toMatchObject({
    LIVE_INGEST_ENDPOINTS: [],
    LIVE_LATENCY_MS: 2000,
    LIVE_MAX_LATENCY_MS: 5000,
    LIVE_SESSION_LIFETIME_S: 86400,
    LIVE_PLUGIN_INGEST_ENDPOINTS: [],
    LIVE_PLUGIN_LATENCY_MS: 300,
    LIVE_PLUGIN_SESSION_LIFETIME_S: 86400,
  });
});

describe("LIVE_INGEST_ENDPOINTS", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_INGEST_ENDPOINTS: value });

  test("unset or empty means no endpoints", () => {
    expect(parse(undefined).data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
    expect(parse("").data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
    expect(parse("[]").data?.LIVE_INGEST_ENDPOINTS).toEqual([]);
  });

  test("parses a JSON array of host and port", () => {
    expect(
      parse('[{"host":"192.168.1.20","port":7000},{"host":"ingest.example.test","port":7001}]').data
        ?.LIVE_INGEST_ENDPOINTS,
    ).toEqual([
      { host: "192.168.1.20", port: 7000 },
      { host: "ingest.example.test", port: 7001 },
    ]);
  });

  test("a host is a hostname or an IP address; anything around it stops boot", () => {
    const hosts = (host: string) => parse(JSON.stringify([{ host, port: 7000 }])).data?.LIVE_INGEST_ENDPOINTS;
    for (const host of ["localhost", "ingest-1.example.test", "203.0.113.9", "2001:db8::1"]) {
      expect(hosts(host)).toEqual([{ host, port: 7000 }]);
    }
    expect(hosts(" ingest.example.test ")).toEqual([{ host: "ingest.example.test", port: 7000 }]);
    for (const bad of [
      "udp://ingest.example.test",
      "ingest.example.test:7000",
      "ingest.example.test/live",
      "two words",
      "[2001:db8::1]",
      `${"a".repeat(63)}.`.repeat(4),
    ]) {
      expect(hosts(bad)).toBeUndefined();
    }
  });

  test("a malformed value stops boot", () => {
    for (const bad of [
      "not json",
      '{"host":"a","port":1}',
      '[{"host":"","port":7000}]',
      '[{"host":"a","port":0}]',
      '[{"host":"a","port":70000}]',
      '[{"host":"a","port":"7000"}]',
      JSON.stringify(Array(33).fill({ host: "a", port: 7000 })),
    ]) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_LATENCY_MS", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_LATENCY_MS: value });

  test("unset or empty means the 2000 ms default", () => {
    expect(parse(undefined).data?.LIVE_LATENCY_MS).toBe(2000);
    expect(parse("").data?.LIVE_LATENCY_MS).toBe(2000);
    expect(parse("  ").data?.LIVE_LATENCY_MS).toBe(2000);
  });

  test("takes whole milliseconds from 800 to LIVE_MAX_LATENCY_MS (default 5000)", () => {
    for (const [raw, ms] of [
      ["800", 800],
      ["4000", 4000],
      ["5000", 5000],
      [" 1500 ", 1500],
    ] as const) {
      expect(parse(raw).data?.LIVE_LATENCY_MS).toBe(ms);
    }
  });

  test("anything else stops boot, never clamped", () => {
    for (const bad of ["799", "5001", "0", "-1", "2000.5", "2e3", "2s", "abc", "100000"]) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_MAX_LATENCY_MS", () => {
  const parse = (max?: string, latency?: string) =>
    envSchema.safeParse({ ...base, LIVE_MAX_LATENCY_MS: max, LIVE_LATENCY_MS: latency });

  test("unset or empty means 5000, what every ingest node takes", () => {
    expect(parse(undefined).data?.LIVE_MAX_LATENCY_MS).toBe(5000);
    expect(parse(" ").data?.LIVE_MAX_LATENCY_MS).toBe(5000);
  });

  test("takes whole milliseconds from 800 to 10000", () => {
    expect(parse("10000", "5000").data).toMatchObject({ LIVE_MAX_LATENCY_MS: 10000, LIVE_LATENCY_MS: 5000 });
    expect(parse("800", "800").data).toMatchObject({ LIVE_MAX_LATENCY_MS: 800, LIVE_LATENCY_MS: 800 });
    for (const bad of ["799", "10001", "5000.5", "abc"]) {
      expect(parse(bad).success).toBe(false);
    }
  });

  test("LIVE_LATENCY_MS above it stops boot", () => {
    expect(parse("3000", "3001").success).toBe(false);
    expect(parse("1500").success).toBe(false); // the 2000 default is over it
  });

  test("LIVE_LATENCY_MS stays at most 5000 even with a higher LIVE_MAX_LATENCY_MS: an app that sends none refuses more", () => {
    for (const latency of ["5001", "8000", "10000"]) {
      expect(parse("10000", latency).success).toBe(false);
    }
  });
});

describe("LIVE_SESSION_LIFETIME_S", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, LIVE_SESSION_LIFETIME_S: value });

  test("unset or empty means the 86400 s (24 h) default", () => {
    expect(parse(undefined).data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
    expect(parse("").data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
    expect(parse("  ").data?.LIVE_SESSION_LIFETIME_S).toBe(86400);
  });

  test("takes whole seconds from 60 to 86400", () => {
    for (const [raw, seconds] of [
      ["60", 60],
      ["3600", 3600],
      ["86400", 86400],
      [" 600 ", 600],
      ["00060", 60],
    ] as const) {
      expect(parse(raw).data?.LIVE_SESSION_LIFETIME_S).toBe(seconds);
    }
  });

  test("anything else stops boot, never clamped", () => {
    for (const bad of ["59", "86401", "0", "-60", "600.5", "6e2", "10m", "abc", "100000", "999999"]) {
      expect(parse(bad).success).toBe(false);
    }
  });
});

describe("LIVE_PLUGIN_* (OBS plugin sessions)", () => {
  const parse = (extra: Record<string, string | undefined>) => envSchema.safeParse({ ...base, ...extra });

  test("defaults: no endpoints, 300 ms, 86400 s, apart from the phone's settings", () => {
    const env = parse({
      LIVE_INGEST_ENDPOINTS: '[{"host":"192.168.1.20","port":7000}]',
      LIVE_LATENCY_MS: "4000",
      LIVE_SESSION_LIFETIME_S: "600",
    }).data;
    expect(env?.LIVE_PLUGIN_INGEST_ENDPOINTS).toEqual([]);
    expect(env?.LIVE_PLUGIN_LATENCY_MS).toBe(300);
    expect(env?.LIVE_PLUGIN_SESSION_LIFETIME_S).toBe(86400);
    expect(
      parse({ LIVE_PLUGIN_LATENCY_MS: " ", LIVE_PLUGIN_SESSION_LIFETIME_S: "" }).data?.LIVE_PLUGIN_LATENCY_MS,
    ).toBe(300);
  });

  test("LIVE_PLUGIN_INGEST_ENDPOINTS takes a JSON array of at most 8 hosts with a port, else boot stops", () => {
    expect(
      parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: '[{"host":"ingest.example.test","port":7001}]' }).data
        ?.LIVE_PLUGIN_INGEST_ENDPOINTS,
    ).toEqual([{ host: "ingest.example.test", port: 7001 }]);
    expect(
      parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: '[{"host":" ingest.example.test ","port":7001}]' }).data
        ?.LIVE_PLUGIN_INGEST_ENDPOINTS,
    ).toEqual([{ host: "ingest.example.test", port: 7001 }]);
    const endpoints = (count: number) => JSON.stringify(Array(count).fill({ host: "a", port: 7001 }));
    expect(parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: endpoints(8) }).success).toBe(true);
    for (const bad of [
      endpoints(9),
      "ingest.example.test:7001",
      "{}",
      '[{"host":"a"}]',
      '[{"port":7001}]',
      '[{"host":" ","port":7001}]',
      '[{"host":"ingest .example.test","port":7001}]',
      '[{"host":"ing\u00e9st.example.test","port":7001}]',
      '[{"host":"a","port":0}]',
      '[{"host":"a","port":70000}]',
    ]) {
      expect(parse({ LIVE_PLUGIN_INGEST_ENDPOINTS: bad }).success).toBe(false);
    }
  });

  test("LIVE_PLUGIN_LATENCY_MS takes whole milliseconds from 100 to 2000, never clamped", () => {
    for (const [raw, ms] of [
      ["100", 100],
      ["300", 300],
      ["2000", 2000],
      [" 450 ", 450],
    ] as const) {
      expect(parse({ LIVE_PLUGIN_LATENCY_MS: raw }).data?.LIVE_PLUGIN_LATENCY_MS).toBe(ms);
    }
    for (const bad of ["99", "2001", "0", "-1", "300.5", "3e2", "300ms", "abc"]) {
      expect(parse({ LIVE_PLUGIN_LATENCY_MS: bad }).success).toBe(false);
    }
  });

  test("LIVE_PLUGIN_SESSION_LIFETIME_S takes whole seconds from 60 to 86400, never clamped", () => {
    for (const [raw, seconds] of [
      ["60", 60],
      ["3600", 3600],
      ["86400", 86400],
    ] as const) {
      expect(parse({ LIVE_PLUGIN_SESSION_LIFETIME_S: raw }).data?.LIVE_PLUGIN_SESSION_LIFETIME_S).toBe(seconds);
    }
    for (const bad of ["59", "86401", "0", "-60", "600.5", "10m", "999999"]) {
      expect(parse({ LIVE_PLUGIN_SESSION_LIFETIME_S: bad }).success).toBe(false);
    }
  });
});

describe("LIVE_MIN_APP_VERSION and LIVE_PLUGIN_MIN_VERSION", () => {
  const parse = (extra: Record<string, string | undefined>) => envSchema.safeParse({ ...base, ...extra });

  test("unset or blank is no minimum; x.y.z is kept, trimmed", () => {
    expect(parse({}).data?.LIVE_MIN_APP_VERSION).toBeUndefined();
    expect(parse({ LIVE_PLUGIN_MIN_VERSION: " " }).data?.LIVE_PLUGIN_MIN_VERSION).toBeUndefined();
    expect(parse({ LIVE_MIN_APP_VERSION: " 0.2.0 " }).data?.LIVE_MIN_APP_VERSION).toBe("0.2.0");
    expect(parse({ LIVE_PLUGIN_MIN_VERSION: "1.10.3" }).data?.LIVE_PLUGIN_MIN_VERSION).toBe("1.10.3");
  });

  test("anything but x.y.z stops boot", () => {
    for (const bad of ["1", "1.2", "v1.2.3", "1.2.3-rc1", "1.2.x", "123456.0.0"]) {
      expect(parse({ LIVE_MIN_APP_VERSION: bad }).success).toBe(false);
      expect(parse({ LIVE_PLUGIN_MIN_VERSION: bad }).success).toBe(false);
    }
  });
});

describe("PBS_FINGERPRINT", () => {
  const parse = (value?: string) => envSchema.safeParse({ ...base, PBS_FINGERPRINT: value });

  test("is optional, and takes a SHA-256 fingerprint with or without colons", () => {
    expect(parse(undefined).success).toBe(true);
    expect(parse(Array(32).fill("AB").join(":")).data?.PBS_FINGERPRINT).toBe("ab".repeat(32));
  });

  test("a value that isn't one stops the start", () => {
    for (const value of ["", "ab".repeat(20), "not a fingerprint"]) expect(parse(value).success).toBe(false);
  });
});
