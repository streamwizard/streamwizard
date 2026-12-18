import { describe, expect, test } from "bun:test";
import { holdsSecret, redact } from "./redact";

const UUID = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const STREAM_KEY = "a".repeat(20) + "0123456789abcdef".repeat(3); // 68 hex-ish
const SESSION_SECRET = "Zm9vYmFy_ZXhhbXBsZS1zZWNyZXQtdmFsdWUtMTIzNDU2"; // base64url, 46

describe("holdsSecret", () => {
  test("srt URL, Bearer, JWT and own secrets; not plain text", () => {
    expect(holdsSecret("srt://host:7000?streamid=x")).toBe(true);
    expect(holdsSecret("Authorization: Bearer abc.def")).toBe(true);
    expect(holdsSecret("eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl")).toBe(true);
    expect(holdsSecret("my own-secret-123 here", ["own-secret-123"])).toBe(true);
    expect(holdsSecret("short abc", ["abc"])).toBe(false);
    expect(holdsSecret("a quiet log line")).toBe(false);
  });
});

describe("redact", () => {
  test("every secret shape becomes <redacted>", () => {
    const lines = [
      `srt://ingest.example:7000?streamid=${STREAM_KEY}&passphrase=hunter22hunter22`,
      `srtla://1.2.3.4:5000`,
      `rtmps://live.twitch.tv/app/live_123456789_AbCdEf`,
      `Authorization: Bearer abc.def-ghi`,
      `token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_nature`,
      `passphrase=hunter22hunter22 next`,
      `"stream_key": "live_1_short"`,
      `key=abc123`,
      `secret ${SESSION_SECRET} end`,
      `stream key ${STREAM_KEY}`,
    ];
    for (const line of lines) {
      const out = redact(line);
      expect(out).toContain("<redacted>");
      for (const bad of [STREAM_KEY, SESSION_SECRET, "hunter22", "live_123456789", "abc.def", "eyJ", "abc123", "live_1_short"]) {
        expect(out).not.toContain(bad);
      }
    }
  });

  test("own secrets are replaced literally", () => {
    expect(redact("x my-own-secret y", ["my-own-secret"])).toBe("x <redacted> y");
  });

  test("IPv4 and IPv6 addresses are masked; times and Rust paths are not", () => {
    expect(redact("from 192.168.1.20:7000")).toBe("from <ip>:7000");
    expect(redact("peer [2a02:a46:1234:5678::1]:7000")).toBe("peer [<ip>]:7000");
    expect(redact("peer fe80::1 and ::1")).toBe("peer <ip> and <ip>");
    expect(redact("2001:db8:0:0:0:0:2:1 up")).toBe("<ip> up");
    expect(redact("12:34:56.789 INFO streamwizard_ingest::srt_in::conn: ok")).toBe("12:34:56.789 INFO streamwizard_ingest::srt_in::conn: ok");
  });

  test("UUIDs and ordinary words stay", () => {
    const line = `user=${UUID} session ${UUID} feed degraded kbps=4200`;
    expect(redact(line)).toBe(line);
  });
});
