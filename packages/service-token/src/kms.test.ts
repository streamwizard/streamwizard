import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { createServiceTokenVerifier, resetSigningKey, serviceAuthHeader, signServiceToken } from "./index";
import { kmsSigningKey } from "./kms-env";
import { publicKeyId, servicePublicKeys } from "./public-keys";
import { createTokenCache } from "./token-cache";

const KEY_ID = "11111111-2222-4333-8444-555555555555";
const LOGIN = { clientId: "client", clientSecret: "the-client-secret" };

/** Infisical, as far as signing needs it. `down` makes it answer 503 to everything. */
function fakeInfisical(privateKey: KeyObject, publicKey: KeyObject) {
  const state = { logins: 0, signings: 0, down: false, validToken: "" };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (state.down) return new Response("the-client-secret", { status: 503 });
      const { pathname } = new URL(req.url);
      const body = req.method === "POST" ? ((await req.json()) as Record<string, string>) : {};
      if (pathname === "/api/v1/auth/universal-auth/login") {
        if (body.clientId !== LOGIN.clientId || body.clientSecret !== LOGIN.clientSecret)
          return new Response("", { status: 401 });
        state.validToken = `access-${++state.logins}`;
        return Response.json({ accessToken: state.validToken, expiresIn: 7200 });
      }
      if (req.headers.get("authorization") !== `Bearer ${state.validToken}`) return new Response("", { status: 401 });
      if (pathname === `/api/v1/kms/keys/${KEY_ID}/public-key`) {
        return Response.json({ publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64") });
      }
      if (pathname !== `/api/v1/kms/keys/${KEY_ID}/sign`) return new Response("", { status: 404 });
      state.signings++;
      const signature = sign(null, Buffer.from(body.data!, "base64"), privateKey).toString("base64");
      return Response.json({ signature, keyId: KEY_ID, signingAlgorithm: body.signingAlgorithm });
    },
  });
  return { state, server, url: `http://127.0.0.1:${server.port}` };
}

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const x = publicKey.export({ format: "jwk" }).x!;
// What a receiver has in its env.
const receiverKeys = servicePublicKeys.parse(`rest-api.${"A".repeat(43)}, web-admin.${x}`);
const toWsServer = createServiceTokenVerifier(receiverKeys, "ws-server");
const toBot = createServiceTokenVerifier(receiverKeys, "discord-bot");

const NAMES = ["INFISICAL_KMS_URL", "KMS_KEY_ID", "KMS_CLIENT_ID", "KMS_CLIENT_SECRET"] as const;
let infisical: ReturnType<typeof fakeInfisical>;

beforeEach(() => {
  infisical = fakeInfisical(privateKey, publicKey);
  process.env.INFISICAL_KMS_URL = infisical.url;
  process.env.KMS_KEY_ID = `web-admin.${KEY_ID}`;
  process.env.KMS_CLIENT_ID = LOGIN.clientId;
  process.env.KMS_CLIENT_SECRET = LOGIN.clientSecret;
  resetSigningKey();
});

afterEach(() => {
  infisical.server.stop(true);
  for (const name of NAMES) delete process.env[name];
  resetSigningKey();
});

describe("a signing key in Infisical KMS", () => {
  test("makes a token the receiver accepts", async () => {
    const token = await signServiceToken("discord-servers", { guild: "42" });
    expect(decodeProtectedHeader(token)).toEqual({ alg: "EdDSA", kid: publicKeyId(x), typ: "JWT" });
    expect(await toBot(token, "discord-servers")).toEqual({ service: "web-admin", claims: { guild: "42" } });
    expect(await serviceAuthHeader("broadcast")).toStartWith("Bearer ");
  });

  test("uses a token again for the same call, not for another one", async () => {
    const [a, b] = await Promise.all([signServiceToken("broadcast"), signServiceToken("broadcast")]);
    expect(await signServiceToken("broadcast")).toBe(a);
    expect(b).toBe(a);
    const one = await signServiceToken("discord-servers", { guild: "1" });
    const two = await signServiceToken("discord-servers", { guild: "2" });
    expect(decodeJwt(one).guild).toBe("1");
    expect(decodeJwt(two).guild).toBe("2");
    expect(infisical.state).toMatchObject({ logins: 1, signings: 3 });
  });

  test("gives every browser a token of its own", async () => {
    expect(await signServiceToken("monitor")).not.toBe(await signServiceToken("monitor"));
  });

  test("logs in again when the login no longer works", async () => {
    await signServiceToken("broadcast");
    infisical.state.validToken = "revoked";
    await toWsServer(await signServiceToken("revoke"), "revoke");
    expect(infisical.state.logins).toBe(2);
  });

  test("fails without showing the login when Infisical is down, then stops asking for a while", async () => {
    infisical.state.down = true;
    const error = await signServiceToken("broadcast").catch((e: Error) => e);
    expect(String(error)).toBe("KmsError: Infisical KMS refused the login (503)");
    infisical.state.down = false;
    await expect(signServiceToken("broadcast")).rejects.toThrow("503");
    expect(infisical.state.logins).toBe(0);
  });

  test("a wrong login is refused", async () => {
    process.env.KMS_CLIENT_SECRET = "wrong";
    resetSigningKey();
    await expect(signServiceToken("broadcast")).rejects.toThrow("refused the login (401)");
  });
});

describe("the settings", () => {
  const good = {
    INFISICAL_KMS_URL: "https://infisical.example.org",
    KMS_KEY_ID: `web-admin.${KEY_ID}`,
    KMS_CLIENT_ID: "client",
    KMS_CLIENT_SECRET: "the-client-secret",
  };

  test("KMS is off without KMS_KEY_ID", () => {
    expect(kmsSigningKey({ ...good, KMS_KEY_ID: undefined })).toBeNull();
    expect(kmsSigningKey(good)).toMatchObject({ service: "web-admin", keyId: KEY_ID });
  });

  test("a wrong setting is named, without its value", () => {
    for (const [name, value] of [
      ["KMS_KEY_ID", `ws-server.${KEY_ID}`],
      ["KMS_KEY_ID", "web-admin.../../secrets"],
      ["KMS_KEY_ID", KEY_ID],
      ["INFISICAL_KMS_URL", "http://infisical.example.org"],
      ["INFISICAL_KMS_URL", "http://localhost.example.org"],
      ["KMS_CLIENT_SECRET", undefined],
    ] as const) {
      expect(() => kmsSigningKey({ ...good, [name]: value })).toThrow(name);
    }
    expect(() => kmsSigningKey({ ...good, KMS_CLIENT_ID: "" })).not.toThrow("the-client-secret");
  });

  test("the list of public keys refuses anything else", () => {
    for (const bad of ["", "web-admin", `ws-server.${x}`, `web-admin.${x}.${x}`, `web-admin.${x},`, '{"keys":[]}']) {
      expect(servicePublicKeys.safeParse(bad).success).toBe(false);
    }
  });
});

describe("createTokenCache", () => {
  test("renews after 30 seconds, and falls back on the last token until 50", async () => {
    let now = 0;
    let made = 0;
    const cache = createTokenCache(() => now);
    const make = async () => `token-${++made}`;
    const fail = async () => Promise.reject(new Error("down"));
    expect(await cache.get("a", make)).toBe("token-1");
    now = 29_000;
    expect(await cache.get("a", make)).toBe("token-1");
    now = 45_000;
    expect(await cache.get("a", fail)).toBe("token-1");
    now = 51_000;
    await expect(cache.get("a", fail)).rejects.toThrow("down");
    expect(await cache.get("a", make)).toBe("token-2");
  });
});
