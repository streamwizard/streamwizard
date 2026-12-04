import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createMinecraftServerAuth } from "./server-auth";

const sha256 = (key: string) => createHash("sha256").update(key).digest("hex");
const SMP_KEY = "a".repeat(64);
const TEST_KEY = "b".repeat(64);
const auth = createMinecraftServerAuth({ smp: sha256(SMP_KEY), "test-server": sha256(TEST_KEY) });

describe("Minecraft server auth", () => {
  test("a known key names its server", () => {
    expect(auth.authenticate(`Bearer ${SMP_KEY}`)).toBe("smp");
    expect(auth.authenticate(`Bearer ${TEST_KEY}`)).toBe("test-server");
  });

  test("a wrong, empty or missing key, or another scheme, is refused", () => {
    for (const header of [null, "", "Bearer ", `Bearer ${SMP_KEY}x`, `bearer ${SMP_KEY}`, `Basic ${SMP_KEY}`, SMP_KEY, `Bearer ${sha256(SMP_KEY)}`]) {
      expect(auth.authenticate(header)).toBeNull();
    }
  });

  test("without keys nothing is configured and nothing gets in", () => {
    const none = createMinecraftServerAuth(undefined);
    expect(none.configured()).toBe(false);
    expect(none.authenticate(`Bearer ${SMP_KEY}`)).toBeNull();
    expect(auth.configured()).toBe(true);
  });
});
