import { describe, expect, test } from "bun:test";
import { capLine, holdsSecret, LINE_CUT, redact, redactLine } from "./redact";

const UUID = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
const STREAM_KEY = "a".repeat(20) + "0123456789abcdef".repeat(3); // 68 hex-ish
const SESSION_SECRET = "Zm9vYmFy_ZXhhbXBsZS1zZWNyZXQtdmFsdWUtMTIzNDU2"; // base64url, 46
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_nature";

describe("holdsSecret (the upload check)", () => {
  test("srt URL, Bearer, JWT and own secrets; not plain text", () => {
    expect(holdsSecret("srt://host:7000?streamid=x")).toBe(true);
    expect(holdsSecret("Authorization: Bearer abc.def")).toBe(true);
    expect(holdsSecret("eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl")).toBe(true);
    expect(holdsSecret("my own-secret-123 here", ["own-secret-123"])).toBe(true);
    expect(holdsSecret("short abc", ["abc"])).toBe(false);
    expect(holdsSecret("a quiet log line")).toBe(false);
  });

  test("the display-only rules don't refuse an upload", () => {
    for (const line of ["passphrase x", "token=abc", "key: abc", "oauth:abcdefghijklmnopqrstuvwxyz0123", STREAM_KEY, "from 10.0.0.1"]) {
      expect(holdsSecret(line)).toBe(false);
    }
  });

  test("the JWT check finds exactly what the old one-regex check found, and redacts the same spans", () => {
    const old = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
    const oldGlobal = new RegExp(old.source, "g");
    // Only characters no display rule touches, so redact() differs from the old replace by JWTs alone.
    const alphabet = ["eyJ", "e", "y", "J", "a", "-", "_", ".", " ", "..", "x", "!"];
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let i = 0; i < 20_000; i++) {
      let s = "";
      for (let j = rand(14); j >= 0; j--) s += alphabet[rand(alphabet.length)];
      expect(holdsSecret(s)).toBe(old.test(s));
      expect(redact(s)).toBe(s.replace(oldGlobal, "<redacted>"));
    }
  });
});

describe("redact", () => {
  const cases: [string, string][] = [
    [`srt://ingest.example:7000?streamid=${STREAM_KEY}&passphrase=hunter22hunter22`, "hunter22"],
    ["srtla://1.2.3.4:5000", "1.2.3.4"],
    ["rtmps://live.twitch.tv/app/live_123456789_AbCdEf", "live_123456789"],
    ["Authorization: Bearer abc.def-ghi", "abc.def"],
    ["Authorization: Token tok_abcdef123", "tok_abcdef"],
    ["x-api-key: k-123456", "k-123456"],
    ["headers: {x-api-key=k-123456}", "k-123456"],
    [`token ${JWT}`, "eyJ"],
    ["passphrase=hunter22hunter22 next", "hunter22"],
    ["passphrase: hunter22", "hunter22"],
    ["passphrase hunter22", "hunter22"],
    ['"password":"pw-value"', "pw-value"],
    ['{\\"password\\":\\"pw-value\\"}', "pw-value"],
    ['{\\"stream_key\\":\\"abc-key\\"}', "abc-key"],
    ['"stream_key": "live_1_short"', "live_1_short"],
    ["key=abc123", "abc123"],
    ["api_key=abc123", "abc123"],
    ["streamid=#!::r=keyvalue,s=secretvalue,m=publish", "secretvalue"],
    ["streamid: #!::r=keyvalue,s=secretvalue", "secretvalue"],
    ["PASS oauth:abcdefghijklmnopqrstuvwxyz0123", "abcdefghij"],
    [`secret ${SESSION_SECRET} end`, SESSION_SECRET],
    [`stream key ${STREAM_KEY}`, STREAM_KEY],
    ["run of 30 abcdefghijABCDEFGHIJ0123456789", "abcdefghijABCDEFGHIJ"],
  ];
  for (const [line, bad] of cases) {
    test(`redacts: ${line.slice(0, 40)}`, () => {
      const out = redact(line);
      expect(out).toContain("<redacted>");
      expect(out).not.toContain(bad);
    });
  }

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

  test("UUIDs, key ids and ordinary words stay", () => {
    const line = `user=${UUID} session ${UUID} stream_key_id=${UUID} feed degraded kbps=4200`;
    expect(redact(line)).toBe(line);
  });

  test("runs without both a letter and a digit stay (OBS separators, long names)", () => {
    for (const line of ["16:59:01.916: ---------------------------------", "ingest_session_stats_retention_job_name", "0000000000000000000000000000000000"]) {
      expect(redact(line)).toBe(line);
    }
  });
});

describe("capLine", () => {
  test("short lines stay; long ones are cut at whitespace with a marker", () => {
    expect(capLine("short", 10)).toBe("short");
    expect(capLine("aaaa bbbb cccc", 12)).toBe(`aaaa bbbb ${LINE_CUT}`);
  });

  test("a cut never leaves the first part of a long key showing", () => {
    const line = `${"x ".repeat(100)}${STREAM_KEY}`;
    const out = redactLine(line, 230);
    expect(out.endsWith(LINE_CUT)).toBe(true);
    expect(out).not.toContain(STREAM_KEY.slice(0, 10));
  });
});

describe("linear time on hostile lines", () => {
  const N = 64 * 1024; // the OBS line cap
  const fill = (unit: string) => unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
  const hostile = [
    "a",
    "key",
    "keyx",
    "_",
    "a-",
    "eyJa-",
    "eyJa.",
    "eyJa.b.c.",
    "eyJ",
    "token",
    "token ",
    "passphrase\t",
    '"stream_key\\":',
    "secret:",
    "streamid=",
    "authorization:",
    "authorization: \t ",
    "srt://",
    "Bearer ",
    "Bearer\t\t",
    "oauth:",
    "1.",
    "1:",
    "a:",
    "::",
    "ab::",
    "1.2.3.",
    'x\\"',
  ];
  redact("warm up eyJa.b.c token x key=y 1.2.3.4 ::1");
  for (const unit of hostile) {
    test(`64 KiB of ${JSON.stringify(unit)} in under 20 ms`, () => {
      const line = fill(unit);
      const t0 = performance.now();
      redactLine(line, N);
      holdsSecret(line);
      expect(performance.now() - t0).toBeLessThan(20);
    });
  }

  test("a 40k-letter word followed by key=", () => {
    const line = `${"a".repeat(40_000)}key=x ${"b".repeat(40_000)}`;
    const t0 = performance.now();
    redact(line);
    expect(performance.now() - t0).toBeLessThan(20);
  });
});
