import { afterAll, afterEach, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { resetSigningKey } from "@repo/service-token";
import { resetIngestLatencyOnWs } from "./broadcast";

const SESSION = "5e550000-0000-4000-8000-000000000001";
const config = { wsServerUrl: "ws://ws.test" };
const savedKey = process.env.WS_SERVICE_SIGNING_JWK;
let status = 200;
const fetched = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(async () => Response.json({ ok: status === 200 }, { status }), { preconnect: () => {} }),
);

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  process.env.WS_SERVICE_SIGNING_JWK = JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d, kid: "k1", svc: "rest-api" });
  resetSigningKey();
});
afterEach(() => {
  status = 200;
  fetched.mockClear();
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.WS_SERVICE_SIGNING_JWK;
  else process.env.WS_SERVICE_SIGNING_JWK = savedKey;
  resetSigningKey();
  mock.restore();
});

test("resetIngestLatencyOnWs posts to the session's reset-latency route with an ingest-sessions token", async () => {
  expect(await resetIngestLatencyOnWs(SESSION, config)).toMatchObject({ ok: true });
  const [url, init] = fetched.mock.calls[0]!;
  expect(url).toBe(`http://ws.test/internal/ingest-sessions/${SESSION}/reset-latency`);
  expect(init?.method).toBe("POST");
  const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  expect(claims).toMatchObject({ aud: "ws-server", scope: "ingest-sessions" });
});

test("a refusal comes back with its status", async () => {
  status = 503;
  expect(await resetIngestLatencyOnWs(SESSION, config)).toEqual({ ok: false, reason: "status", status: 503 });
});
