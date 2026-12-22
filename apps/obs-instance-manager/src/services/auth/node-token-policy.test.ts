import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "bun:test";
import { NODE_TOKEN_POLICY } from "./node-token-policy";

// The signer policy is hand-copied from
// packages/node-token/src/policy.ts (NODE_TOKEN_SIGNER_POLICY). Changing one
// side without the other must fail a test.
const PINNED = {
  "web-admin": { roles: ["admin"], scopes: ["admin:instances", "admin:ws-ticket"] },
  "web-streamwizard": {
    roles: ["user"],
    scopes: ["instances:create", "instances:read", "instances:control", "instances:delete", "files", "ws-ticket"],
  },
  "rest-api": { roles: ["user"], scopes: ["instances:control", "obs:command"] },
};

const normalise = (table: Record<string, { roles: readonly string[]; scopes: readonly string[] }>) =>
  Object.fromEntries(
    Object.entries(table).map(([svc, p]) => [svc, { roles: [...p.roles].sort(), scopes: [...p.scopes].sort() }]),
  );

test("policy matches the pinned copy of the streamwizard table", () => {
  expect(normalise(NODE_TOKEN_POLICY)).toEqual(normalise(PINNED));
});

// Compare with the real file too, once it exports the table. STREAMWIZARD_DIR
// points at another checkout (the local full-stack layout).
const swPolicy = resolve(
  process.env.STREAMWIZARD_DIR ?? resolve(import.meta.dir, "../../../../.."),
  "packages/node-token/src/policy.ts",
);
const { NODE_TOKEN_SIGNER_POLICY } = existsSync(swPolicy) ? await import(swPolicy) : {};
test.skipIf(!NODE_TOKEN_SIGNER_POLICY)("policy matches packages/node-token/src/policy.ts", () => {
  expect(normalise(NODE_TOKEN_POLICY)).toEqual(normalise(NODE_TOKEN_SIGNER_POLICY));
});
