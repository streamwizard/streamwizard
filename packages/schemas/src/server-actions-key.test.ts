import { describe, expect, test } from "bun:test";
import { serverActionsKeySchema } from "./server-actions-key";

const accepts = (value: string) => serverActionsKeySchema.safeParse(value).success;
const keyOf = (bytes: number) => Buffer.alloc(bytes, 0xfb).toString("base64");

describe("serverActionsKeySchema", () => {
  test("accepts base64 of every AES key size", () => {
    for (const bytes of [16, 24, 32]) expect(accepts(keyOf(bytes))).toBe(true);
  });

  test("refuses other lengths and other encodings", () => {
    for (const bytes of [8, 15, 31, 33, 48]) expect(accepts(keyOf(bytes))).toBe(false);
    expect(accepts("a".repeat(64))).toBe(false);
    expect(accepts(Buffer.alloc(32, 0xfb).toString("base64url"))).toBe(false);
    expect(accepts(`${keyOf(32)}\n`)).toBe(false);
    expect(accepts("")).toBe(false);
  });
});
