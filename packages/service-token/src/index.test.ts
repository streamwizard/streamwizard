import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { calculateJwkThumbprint, decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  createServiceTokenVerifier,
  looksLikeJwt,
  resetSigningKey,
  SERVICE_TOKEN_AUDIENCE,
  SERVICE_TOKEN_ISSUER,
  serviceAuthHeader,
  signServiceToken,
  type ServiceJwk,
  type ServiceName,
  type ServiceTokenVerifier,
} from "./index";

type Pair = { signing: string; publicJwk: ServiceJwk; privateKey: CryptoKey };

async function makePair(svc: ServiceName): Promise<Pair> {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const pub = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(pub);
  return {
    signing: JSON.stringify({ ...(await exportJWK(privateKey)), kid, alg: "EdDSA", svc }),
    publicJwk: { ...pub, kid, alg: "EdDSA", svc },
    privateKey,
  };
}

let restApi: Pair;
let overlay: Pair;
let verify: ServiceTokenVerifier;

function useKey(pair: Pair | null) {
  if (pair) process.env.WS_SERVICE_SIGNING_JWK = pair.signing;
  else delete process.env.WS_SERVICE_SIGNING_JWK;
  resetSigningKey();
}

beforeAll(async () => {
  restApi = await makePair("rest-api");
  overlay = await makePair("web-overlay");
  verify = createServiceTokenVerifier({ keys: [restApi.publicJwk, overlay.publicJwk] });
});

beforeEach(() => useKey(restApi));

describe("sign and verify", () => {
  test("a service's token verifies as that service, for that action", async () => {
    const token = await signServiceToken("broadcast");
    expect(await verify(token, "broadcast")).toEqual({ service: "rest-api", claims: {} });
  });

  test("a token signed for one action is refused for another", async () => {
    const token = await signServiceToken("broadcast");
    await expect(verify(token, "revoke")).rejects.toThrow();
  });

  test("a service can't do what its policy doesn't allow, even with a valid token", async () => {
    useKey(overlay);
    const token = await signServiceToken("revoke");
    await expect(verify(token, "revoke")).rejects.toThrow("web-overlay may not revoke");
  });

  test("a key can't claim to be another service", async () => {
    const forged = await new SignJWT({ scope: "broadcast" })
      .setProtectedHeader({ alg: "EdDSA", kid: overlay.publicJwk.kid })
      .setIssuer(SERVICE_TOKEN_ISSUER)
      .setAudience(SERVICE_TOKEN_AUDIENCE)
      .setSubject("rest-api")
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti("j")
      .sign(overlay.privateKey);
    await expect(verify(forged, "broadcast")).rejects.toThrow("another service");
  });

  test("an unknown key is refused", async () => {
    const stranger = await makePair("rest-api");
    useKey(stranger);
    await expect(verify(await signServiceToken("broadcast"), "broadcast")).rejects.toThrow();
  });

  test("an old token is refused", async () => {
    const old = await new SignJWT({ scope: "broadcast" })
      .setProtectedHeader({ alg: "EdDSA", kid: restApi.publicJwk.kid })
      .setIssuer(SERVICE_TOKEN_ISSUER)
      .setAudience(SERVICE_TOKEN_AUDIENCE)
      .setSubject("rest-api")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
      .setJti("j")
      .sign(restApi.privateKey);
    await expect(verify(old, "broadcast")).rejects.toThrow();
  });

  test("the verifier refuses a private key in its key set", () => {
    const priv = JSON.parse(restApi.signing) as ServiceJwk;
    expect(() => createServiceTokenVerifier({ keys: [priv] })).toThrow("public keys only");
  });
});

describe("ingest-node tokens", () => {
  test("carry the node they were signed for", async () => {
    const token = await signServiceToken("ingest-node", { node: "node-a" });
    expect(await verify(token, "ingest-node")).toEqual({ service: "rest-api", claims: { node: "node-a" } });
  });

  test("can't be signed without a node", async () => {
    await expect(signServiceToken("ingest-node")).rejects.toThrow("node claim");
    await expect(signServiceToken("ingest-node", { node: "" })).rejects.toThrow("node claim");
  });

  test("are refused without a node even when the signature is valid", async () => {
    const bare = await new SignJWT({ scope: "ingest-node" })
      .setProtectedHeader({ alg: "EdDSA", kid: restApi.publicJwk.kid })
      .setIssuer(SERVICE_TOKEN_ISSUER)
      .setAudience(SERVICE_TOKEN_AUDIENCE)
      .setSubject("rest-api")
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti("j")
      .sign(restApi.privateKey);
    await expect(verify(bare, "ingest-node")).rejects.toThrow("node claim");
  });

  test("only rest-api may issue them", async () => {
    useKey(overlay);
    await expect(verify(await signServiceToken("ingest-node", { node: "node-a" }), "ingest-node")).rejects.toThrow(
      "web-overlay may not ingest-node",
    );
  });

  test("a token for another action can't open an ingest-node socket", async () => {
    await expect(verify(await signServiceToken("broadcast"), "ingest-node")).rejects.toThrow();
  });

  test("extra claims can't replace the token's own", async () => {
    await expect(signServiceToken("broadcast", { sub: "web-admin" })).rejects.toThrow("reserved");
    await expect(signServiceToken("broadcast", { scope: "bot" })).rejects.toThrow("reserved");
  });
});

describe("serviceAuthHeader", () => {
  test("prefers a signed token when the service has a key", async () => {
    const header = await serviceAuthHeader("broadcast");
    expect(header?.startsWith("Bearer ")).toBe(true);
    expect(looksLikeJwt(header!.slice(7))).toBe(true);
  });

  test("is null without a key: there is no shared-secret fallback", async () => {
    useKey(null);
    expect(await serviceAuthHeader("broadcast")).toBeNull();
  });
});

describe("auto-switcher tokens (rest-api's internal routes)", () => {
  let switcher: Pair;
  let verifySwitcher: ServiceTokenVerifier;
  beforeAll(async () => {
    switcher = await makePair("obs-auto-switcher");
    verifySwitcher = createServiceTokenVerifier({ keys: [restApi.publicJwk, switcher.publicJwk] });
  });

  test("are for rest-api, not ws-server", async () => {
    useKey(switcher);
    const token = await signServiceToken("auto-switcher");
    expect(decodeJwt(token).aud).toBe("rest-api");
    expect(await verifySwitcher(token, "auto-switcher")).toEqual({ service: "obs-auto-switcher", claims: {} });
    // ws-server's scopes keep their audience, so the two can't be swapped.
    await expect(verifySwitcher(token, "consumer")).rejects.toThrow();
    await expect(verifySwitcher(await signServiceToken("consumer"), "auto-switcher")).rejects.toThrow();
  });

  test("a token with the ws-server audience is refused", async () => {
    const wrongAud = await new SignJWT({ scope: "auto-switcher" })
      .setProtectedHeader({ alg: "EdDSA", kid: switcher.publicJwk.kid })
      .setIssuer(SERVICE_TOKEN_ISSUER)
      .setAudience(SERVICE_TOKEN_AUDIENCE)
      .setSubject("obs-auto-switcher")
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti("j")
      .sign(switcher.privateKey);
    await expect(verifySwitcher(wrongAud, "auto-switcher")).rejects.toThrow();
  });

  test("only obs-auto-switcher may use them", async () => {
    useKey(restApi);
    await expect(verifySwitcher(await signServiceToken("auto-switcher"), "auto-switcher")).rejects.toThrow("may not");
  });
});
