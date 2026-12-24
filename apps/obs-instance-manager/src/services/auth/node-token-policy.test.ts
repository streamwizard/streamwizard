import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "bun:test";
import { NODE_TOKEN_POLICY, signerAllows } from "./node-token-policy";

type NodePolicy = Record<string, { roles: readonly string[]; scopes: readonly string[] }>;
type SignerPolicy = Record<string, { role: string; scopes: readonly string[] }>;

// The signer policy is hand-copied from packages/node-token/src/policy.ts
// (NODE_TOKEN_SIGNER_POLICY). Changing one side without the other must fail a test.
const PINNED: NodePolicy = {
  "web-admin": { roles: ["admin"], scopes: ["admin:instances", "admin:ws-ticket"] },
  "web-streamwizard": {
    roles: ["user"],
    scopes: ["instances:create", "instances:read", "instances:control", "instances:delete", "files", "ws-ticket"],
  },
  "rest-api": { roles: ["user"], scopes: ["instances:control", "instances:delete", "obs:command"] },
};

// What this node accepts on top of the streamwizard table: tokens rest-api
// does not sign from that table yet (SWIRL-419, SWIRL-431). Anything else
// extra here is drift.
const NODE_ONLY: Record<string, readonly string[]> = {
  "rest-api": ["instances:control", "obs:command"],
};

const normalise = (table: NodePolicy) =>
  Object.fromEntries(
    Object.entries(table).map(([svc, p]) => [svc, { roles: [...p.roles].sort(), scopes: [...p.scopes].sort() }]),
  );

test("policy matches the pinned copy of the streamwizard table", () => {
  expect(normalise(NODE_TOKEN_POLICY)).toEqual(normalise(PINNED));
});

test("accepts the tokens our apps sign, and refuses what no app may sign", () => {
  expect(signerAllows("web-admin", "admin", "admin:instances")).toBe(true);
  expect(signerAllows("rest-api", "user", "instances:delete")).toBe(true);
  expect(signerAllows("web-admin", "user", "instances:create")).toBe(false);
  expect(signerAllows("web-admin", "admin", "instances:create")).toBe(false);
  expect(signerAllows("web-admin", "admin", "files")).toBe(false);
  expect(signerAllows("rest-api", "admin", "instances:delete")).toBe(false);
  expect(signerAllows("rest-api", "user", "instances:create")).toBe(false);
  expect(signerAllows("web-streamwizard", "admin", "admin:instances")).toBe(false);
  expect(signerAllows("web-streamwizard", "user", "obs:command")).toBe(false);
  expect(signerAllows("someone-else", "user", "instances:read")).toBe(false);
});

// Compare with the real file too. Inside the monorepo it is always there;
// STREAMWIZARD_DIR points at another checkout when this app is built on its own.
const swPolicy = resolve(
  process.env.STREAMWIZARD_DIR ?? resolve(import.meta.dir, "../../../../.."),
  "packages/node-token/src/policy.ts",
);
const { NODE_TOKEN_SIGNER_POLICY } = (existsSync(swPolicy) ? await import(swPolicy) : {}) as {
  NODE_TOKEN_SIGNER_POLICY?: SignerPolicy;
};

test.skipIf(!NODE_TOKEN_SIGNER_POLICY)("accepts everything packages/node-token/src/policy.ts lets a signer sign", () => {
  const signers = NODE_TOKEN_SIGNER_POLICY ?? {};
  expect(Object.keys(NODE_TOKEN_POLICY).sort()).toEqual(Object.keys(signers).sort());
  for (const [svc, { role, scopes }] of Object.entries(signers)) {
    expect(NODE_TOKEN_POLICY[svc]?.roles).toEqual([role]);
    const extra = NODE_ONLY[svc] ?? [];
    const accepted: string[] = [...(NODE_TOKEN_POLICY[svc]?.scopes ?? [])];
    expect(accepted.sort()).toEqual([...scopes, ...extra].sort());
  }
});

test("the comparison with packages/node-token/src/policy.ts runs inside the monorepo", () => {
  // A renamed export would make the test above skip without anyone noticing.
  if (existsSync(swPolicy)) expect(NODE_TOKEN_SIGNER_POLICY).toBeDefined();
});
