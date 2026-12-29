import { beforeEach, expect, mock, test } from "bun:test";
import { servicePublicKeys } from "@repo/service-token/public-keys";

const env: Record<string, unknown> = {};
mock.module("@/env", () => ({ env }));
const { internalCallerKeys, nodeTokenKeys } = await import("./service-keys");

const [a, b] = ["A".repeat(43), "B".repeat(43)];

beforeEach(() => {
  for (const name of Object.keys(env)) delete env[name];
});

test("without keys nobody gets in, and a node gets null", () => {
  expect(internalCallerKeys()).toBeUndefined();
  expect(nodeTokenKeys()).toBeNull();
});

test("the old list and the new one count together", () => {
  env.REST_API_SERVICE_JWKS = { keys: [{ kty: "OKP", crv: "Ed25519", x: a, kid: "old", svc: "web-admin" }] };
  env.NODE_TOKEN_PUBLIC_JWKS = { keys: [{ kty: "OKP", crv: "Ed25519", x: a, kid: "old-node", svc: "web-admin" }] };
  env.SERVICE_PUBLIC_KEYS = servicePublicKeys.parse(`web-admin.${a},web-overlay.${b}`);
  expect(internalCallerKeys()?.keys.map((key) => key.svc)).toEqual(["web-admin", "web-admin", "web-overlay"]);
  // web-overlay signs no node tokens, so a node never hears of its key.
  expect(nodeTokenKeys()?.keys.map((key) => key.svc)).toEqual(["web-admin", "web-admin"]);
});
