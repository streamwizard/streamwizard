import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServiceTokenVerifier } from "@repo/service-token";
import { servicePublicKeys } from "@repo/service-token/public-keys";
import { resetSigningKey, signNodeToken, verifyNodeToken } from "./index";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const x = publicKey.export({ format: "jwk" }).x!;
const keyId = "11111111-2222-4333-8444-555555555555";
const input = { nodeId: "node-1", userId: "user-1", scope: "instances:read", role: "user" } as const;
const saved = { ...process.env };
let server: ReturnType<typeof Bun.serve>;

/** Infisical, as far as signing needs it. */
beforeEach(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname.endsWith("/login")) return Response.json({ accessToken: "access", expiresIn: 3600 });
      if (pathname.endsWith("/public-key")) {
        return Response.json({ publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64") });
      }
      const { data } = (await req.json()) as { data: string };
      return Response.json({ signature: sign(null, Buffer.from(data, "base64"), privateKey).toString("base64") });
    },
  });
  delete process.env.NODE_TOKEN_SIGNING_JWK;
  process.env.INFISICAL_KMS_URL = `http://127.0.0.1:${server.port}`;
  process.env.KMS_KEY_ID = `web-streamwizard.${keyId}`;
  process.env.KMS_CLIENT_ID = "client";
  process.env.KMS_CLIENT_SECRET = "secret";
  resetSigningKey();
});

afterEach(() => {
  server.stop(true);
  for (const name of ["INFISICAL_KMS_URL", "KMS_KEY_ID", "KMS_CLIENT_ID", "KMS_CLIENT_SECRET", "NODE_TOKEN_SIGNING_JWK"]) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetSigningKey();
});

test("the app's key in KMS makes a node token, a new one every time", async () => {
  const jwks = servicePublicKeys.parse(`web-streamwizard.${x}`);
  const token = await signNodeToken(input);
  expect(await verifyNodeToken(token, jwks, "node-1")).toMatchObject({ userId: "user-1", scope: "instances:read" });
  await expect(verifyNodeToken(token, jwks, "node-2")).rejects.toThrow();
  expect(await signNodeToken(input)).not.toBe(token);
});

test("a node token is no service token", async () => {
  const verify = createServiceTokenVerifier(servicePublicKeys.parse(`web-streamwizard.${x}`), "ws-server");
  await expect(verify(await signNodeToken(input), "broadcast")).rejects.toThrow();
});

test("an app signs only what it may", async () => {
  await expect(signNodeToken({ ...input, scope: "admin:instances", role: "admin" })).rejects.toThrow("may not sign");
});
