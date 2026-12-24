import { expect, test } from "bun:test";
import { discordNonce } from "./nonce";

test("is the same for the same parts, and fits Discord's 25 characters", () => {
  const nonce = discordNonce("alert", "3f0c3c6e-8f1b-4f55-9d6b-1c0a8f8f7f11", "2");
  expect(nonce).toBe(discordNonce("alert", "3f0c3c6e-8f1b-4f55-9d6b-1c0a8f8f7f11", "2"));
  expect(nonce).toMatch(/^[\w-]{25}$/);
});

test("differs per feature, per id and by where the parts split", () => {
  const nonces = [discordNonce("alert", "1"), discordNonce("clip", "1"), discordNonce("alert", "2"), discordNonce("alert", "1", "2"), discordNonce("alert", "12")];
  expect(new Set(nonces).size).toBe(nonces.length);
});
