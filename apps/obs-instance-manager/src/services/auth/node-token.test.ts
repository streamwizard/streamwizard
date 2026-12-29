import { beforeAll, expect, mock, test } from "bun:test";
import { ADMIN_NODE_SCOPES, NODE_TOKEN_SIGNERS, USER_NODE_SCOPES } from "@repo/node-token/policy";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { Node } from "@/types";

/** What this node takes, written out here on purpose: a change of the shared table has to be made in this list too. */
const ACCEPTED = [
  "web-admin admin admin:instances",
  "web-admin admin admin:ws-ticket",
  "web-streamwizard user instances:create",
  "web-streamwizard user instances:read",
  "web-streamwizard user instances:control",
  "web-streamwizard user instances:delete",
  "web-streamwizard user files",
  "web-streamwizard user ws-ticket",
  "rest-api user instances:control",
  "rest-api user instances:delete",
  "rest-api user obs:command",
];

let privateKey: CryptoKey;
let keys: JWK[];
const node = async () => ({ id: "node-a", node_token_jwks: { keys } }) as Node;
mock.module("@/services/cache/node-cache", () => ({ getCachedNode: node, refreshNode: node }));
const { verifyNodeToken } = await import("./node-token");

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey;
  const publicJwk = await exportJWK(pair.publicKey);
  keys = [...NODE_TOKEN_SIGNERS, "someone-else"].map((svc) => ({ ...publicJwk, kid: svc, svc }) as JWK);
});

/** Whether the node takes a token with this role and scope from this signer's key. */
async function accepts(signer: string, role: string, scope: string): Promise<boolean> {
  const token = await new SignJWT({ role, scope })
    .setProtectedHeader({ alg: "EdDSA", kid: signer })
    .setIssuer("streamwizard-node-token")
    .setAudience("node-a")
    .setSubject("user-1")
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(privateKey);
  return verifyNodeToken(token).then(
    (claims) => claims.scope === scope && claims.role === role,
    () => false,
  );
}

test("the node takes what our apps sign and nothing else: every signer, role and scope", async () => {
  const accepted: string[] = [];
  for (const signer of [...NODE_TOKEN_SIGNERS, "someone-else"]) {
    for (const role of ["user", "admin"]) {
      for (const scope of [...USER_NODE_SCOPES, ...ADMIN_NODE_SCOPES]) {
        if (await accepts(signer, role, scope)) accepted.push(`${signer} ${role} ${scope}`);
      }
    }
  }
  expect(accepted.sort()).toEqual([...ACCEPTED].sort());
});
