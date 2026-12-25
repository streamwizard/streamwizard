import { afterEach, describe, expect, test } from "bun:test";
import { claimIngestNodeSchema, endIngestSessionSchema, openIngestSessionSchema, patchIngestNodeMeSchema, privacySceneSchema } from "./schemas";
import { parseUuid } from "@/lib/node-schemas";

describe("ingest node bodies", () => {
  // What ingest-server's install.sh sends.
  const claim = { token: "t", cpu_cores: 4, ram_total_mb: 8000, storage_total_mb: 100000, public_ip: "203.0.113.4", lan_ip: "10.0.0.5", tailscale_ip: null };

  test("claim passes with IPv4, IPv6 or null addresses; unknown keys are stripped", () => {
    expect(claimIngestNodeSchema.parse({ ...claim, node_id: "x" })).toEqual(claim);
    expect(claimIngestNodeSchema.parse({ ...claim, public_ip: "2001:db8::1" }).public_ip).toBe("2001:db8::1");
    expect(claimIngestNodeSchema.parse({ token: "t" })).toEqual({ token: "t" });
  });

  test("a junk address becomes null instead of failing the claim", () => {
    expect(claimIngestNodeSchema.parse({ ...claim, public_ip: "<html>", lan_ip: 7 })).toMatchObject({ public_ip: null, lan_ip: null });
  });

  test("claim refuses a missing token and non-integer counts", () => {
    expect(claimIngestNodeSchema.safeParse({ ...claim, token: undefined }).success).toBe(false);
    expect(claimIngestNodeSchema.safeParse({ ...claim, cpu_cores: 2.5 }).success).toBe(false);
    expect(claimIngestNodeSchema.safeParse({ ...claim, ram_total_mb: -1 }).success).toBe(false);
  });

  describe("the address OBS fetches the feed from", () => {
    const appEnv = process.env.APP_ENV;
    afterEach(() => {
      if (appEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = appEnv;
    });
    const reports = (tailscale_ip: unknown) => patchIngestNodeMeSchema.safeParse({ tailscale_ip }).success;
    const outside = ["203.0.113.4", "192.168.1.20", "127.0.0.1", "100.63.255.255", "100.128.0.0"];

    test.each(["production", "staging"])("in %s it is a tailnet IPv4 address", (name) => {
      process.env.APP_ENV = name;
      expect(["100.64.0.0", "100.100.20.3", "100.127.255.255"].map(reports)).toEqual([true, true, true]);
      for (const ip of [...outside, "fd7a:115c:a1e0::1", "ingest.test", "", undefined]) expect(reports(ip)).toBe(false);
      // The install goes on: the node reports its address once it has joined.
      for (const ip of outside) expect(claimIngestNodeSchema.parse({ ...claim, tailscale_ip: ip }).tailscale_ip).toBeNull();
      expect(claimIngestNodeSchema.parse({ ...claim, tailscale_ip: "100.64.0.9" }).tailscale_ip).toBe("100.64.0.9");
    });

    test("in local development it can be any IPv4 address", () => {
      process.env.APP_ENV = "development";
      expect(outside.every(reports)).toBe(true);
      expect(claimIngestNodeSchema.parse({ ...claim, tailscale_ip: "192.168.1.20" }).tailscale_ip).toBe("192.168.1.20");
      expect(["ingest.test", "", undefined].some(reports)).toBe(false);
    });
  });
});

describe("PATCH /me", () => {
  const takes = (body: unknown) => patchIngestNodeMeSchema.safeParse(body).success;

  test("takes an address, a version or both, and not neither", () => {
    expect(takes({ tailscale_ip: "100.64.0.9" })).toBe(true);
    expect(takes({ ingest_version: "sha-abc1234" })).toBe(true);
    expect(takes({ tailscale_ip: "100.64.0.9", ingest_version: "sha-abc1234" })).toBe(true);
    expect(takes({})).toBe(false);
    expect(takes({ tailscale_ip: "", ingest_version: "sha-abc1234" })).toBe(false);
  });

  test("a version is an image tag", () => {
    for (const version of ["sha-abc1234", "v1.2.0", "0.1.0-dev", "x".repeat(64)]) expect(takes({ ingest_version: version })).toBe(true);
    for (const version of ["", "-x", "a b", "<script>", "x".repeat(65), 5, null]) expect(takes({ ingest_version: version })).toBe(false);
  });

  test("nothing else gets through to the node's row", () => {
    expect(patchIngestNodeMeSchema.parse({ ingest_version: "sha-abc1234", status: "pending" })).toEqual({ ingest_version: "sha-abc1234" });
  });
});

describe("session bodies", () => {
  const WIRE_ID = "9f3c2a71e04b5d18";

  test("each protocol takes its own credential only", () => {
    const takes = (body: unknown) => openIngestSessionSchema.safeParse(body).success;
    for (const protocol of ["rtmp", "srt", "srtla"]) {
      expect(takes({ protocol, stream_key: "k", remote_ip: null })).toBe(true);
      expect(takes({ protocol, live_session_id: WIRE_ID })).toBe(false);
    }
    expect(takes({ protocol: "swl", live_session_id: WIRE_ID, remote_ip: "203.0.113.4" })).toBe(true);
    expect(takes({ protocol: "swl", stream_key: "k" })).toBe(false);
    for (const id of [WIRE_ID.toUpperCase(), "0000000000000000", WIRE_ID.slice(1)]) {
      expect(takes({ protocol: "swl", live_session_id: id })).toBe(false);
    }
  });

  test("the end of a session goes through without a reason, and with one we don't know", () => {
    expect(endIngestSessionSchema.parse({ last_bitrate_kbps: 100 }).reason).toBeUndefined();
    expect(endIngestSessionSchema.parse({ last_bitrate_kbps: 100, reason: "exploded" }).reason).toBeUndefined();
    expect(endIngestSessionSchema.parse({ last_bitrate_kbps: 100, reason: "replaced" }).reason).toBe("replaced");
  });

  test("a scene is a lower-case id; a field we don't know doesn't matter", () => {
    const scene = "0a1b2c3d-0000-4000-8000-0000000000e1";
    expect(privacySceneSchema.parse({ scene_uuid: scene, newer: 1 })).toEqual({ scene_uuid: scene });
    for (const body of [null, {}, { scene_uuid: scene.toUpperCase() }, { scene_uuid: "Privacy" }]) {
      expect(privacySceneSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("parseUuid", () => {
  test("only UUIDs come back", () => {
    expect(parseUuid("0e0e0000-0000-4000-8000-000000000001")).toBe("0e0e0000-0000-4000-8000-000000000001");
    for (const bad of [undefined, "", "vram", "0e0e0000-0000-4000-8000-00000000000g", "1' or '1'='1"]) {
      expect(parseUuid(bad)).toBeNull();
    }
  });
});
