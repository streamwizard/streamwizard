import { expect, test } from "bun:test";
import { newSessionSecret, newWireId, parseWireId } from "./credentials";

test("a wire id is 16 lowercase hex characters, and never all zero", () => {
  expect(parseWireId("9f3c2a71e04b5d18")).toBe("9f3c2a71e04b5d18");
  for (const bad of [
    undefined,
    "",
    "0000000000000000",
    "9F3C2A71E04B5D18",
    "9f3c2a71e04b5d1",
    "9f3c2a71e04b5d180",
    "9f3c2a71e04b5d1g",
    " 9f3c2a71e04b5d1",
    "9f3c2a71e04b5d18\n",
  ]) {
    expect(parseWireId(bad)).toBeNull();
  }
});

test("new ids parse and differ", () => {
  const ids = new Set(Array.from({ length: 1000 }, newWireId));
  expect(ids.size).toBe(1000);
  for (const id of ids) expect(parseWireId(id)).toBe(id);
});

test("a new secret is 32 bytes as base64url without padding", () => {
  const secret = newSessionSecret();
  expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(secret, "base64url")).toHaveLength(32);
  expect(newSessionSecret()).not.toBe(secret);
});
