import { expect, test } from "bun:test";
import { parseNodeTokenJwks } from "@/lib/node-token-jwks";

const publicKey = { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", kid: "k1", alg: "EdDSA", svc: "web-streamwizard" };

test("accepts Ed25519 public keys", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [publicKey, { ...publicKey, kid: "k2", svc: "web-admin" }] }))?.keys).toHaveLength(2);
});

test("refuses a key without a known signer", () => {
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, svc: undefined }] }))).toBeNull();
  expect(parseNodeTokenJwks(JSON.stringify({ keys: [{ ...publicKey, svc: "web-overlay" }] }))).toBeNull();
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
