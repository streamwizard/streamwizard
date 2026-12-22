import { expect, test } from "bun:test";
import { kidsWithoutSigner, parseNodeTokenJwks } from "@/lib/node-token-jwks";

const publicKey = { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", kid: "k1", alg: "EdDSA" };

test("accepts Ed25519 public keys", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [publicKey, { ...publicKey, kid: "k2" }] }))?.keys).toHaveLength(2);
});

test("keeps svc, so nodes get it too, and accepts a key without one", () => {
  const jwks = parseNodeTokenJwks(JSON.stringify({ keys: [publicKey, { ...publicKey, kid: "k2", svc: "web-admin" }] }));
  expect(jwks?.keys.map((key) => key.svc)).toEqual([undefined, "web-admin"]);
  expect(kidsWithoutSigner(jwks)).toEqual(["k1"]);
  expect(kidsWithoutSigner(null)).toEqual([]);
});

test("refuses an unknown svc", () => {
  for (const svc of ["web-overlay", "", null]) {
    expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, svc }] }))).toBeNull();
  }
});

test("refuses two keys with the same kid", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [publicKey, { ...publicKey, svc: "web-admin" }] }))).toBeNull();
});

test("refuses a private key", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, d: "secret" }] }))).toBeNull();
});

test("refuses keys without a kid, other key types and junk", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, kid: undefined }] }))).toBeNull();
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, kty: "oct", k: "abc" }] }))).toBeNull();
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [] }))).toBeNull();
  expect(parseNodeTokenJwks("not json")).toBeNull();
});
