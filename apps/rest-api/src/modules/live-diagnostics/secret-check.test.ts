import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { hashStreamKey } from "@repo/supabase/queries/ingest/ingest";
import type { LiveDiagnosticsSecrets } from "@repo/supabase/queries/live/diagnostics-secrets";
import { createSecretCheck } from "./secret-check";

/** How createIngestKey makes one, and what of it is stored. */
const newKey = () => randomBytes(32).toString("hex");
const stored = (key: string) => ({ stream_key_hash: hashStreamKey(key), stream_key_prefix: key.slice(0, 8) });
const check = (own: Partial<LiveDiagnosticsSecrets>) => createSecretCheck({ streamKeys: [], secrets: [], srtPassphrases: [], ...own });

describe("the user's stream keys", () => {
  const first = newKey();
  const second = newKey();
  const isSecret = check({ streamKeys: [stored(first), stored(second)] });

  it("are found anywhere in a text, by their hash", () => {
    for (const key of [first, second]) {
      for (const text of [key, `key in use ${key}!`, `{"stream_key":"${key}"}`, `path/live/${key}/index`, `ab12${key}cd34`]) {
        expect(isSecret(text)).toBe(true);
      }
    }
  });

  it("are found after a run that starts the same", () => {
    const prefix = first.slice(0, 8);
    expect(isSecret(`${prefix}${first}`)).toBe(true);
    expect(isSecret(`${prefix}... ${prefix}${"0".repeat(56)} ${first}`)).toBe(true);
    const repeating = "abababab".repeat(8);
    expect(check({ streamKeys: [stored(repeating)] })(`ab${repeating}`)).toBe(true);
  });

  it("don't make another key, a checksum or the start of the key a secret", () => {
    expect(isSecret(newKey())).toBe(false);
    expect(isSecret(`key ${first.slice(0, 8)}... and ${first.slice(0, 63)}`)).toBe(false);
    expect(isSecret(first.toUpperCase().replaceAll(/[0-9]/g, "x"))).toBe(false);
  });

  it("refuse a text that is full of lookalikes", () => {
    const lookalike = `${first.slice(0, 8)}${"0".repeat(56)} `;
    expect(check({ streamKeys: [stored(first)] })(lookalike.repeat(1000))).toBe(false);
    expect(check({ streamKeys: [stored(first)] })(lookalike.repeat(1001))).toBe(true);
  });
});

describe("the user's other secrets", () => {
  it("are found as they are, except very short ones", () => {
    const isSecret = check({ secrets: ["own-session-secret", "short"] });
    expect(isSecret("secret=own-session-secret&x=1")).toBe(true);
    expect(isSecret("a short line")).toBe(false);
  });

  it("include an SRT passphrase, unless it is only letters", () => {
    const isSecret = check({ srtPassphrases: ["correct-horse-42", "streamwizard"] });
    expect(isSecret("passphrase is correct-horse-42")).toBe(true);
    expect(isSecret("org.streamwizard.live started")).toBe(false);
  });
});

it("a text with the shape of a secret is one, whoever's it is", () => {
  expect(check({})("push to srt://1.2.3.4:7000")).toBe(true);
  expect(check({})("12:00:01 link up")).toBe(false);
});
