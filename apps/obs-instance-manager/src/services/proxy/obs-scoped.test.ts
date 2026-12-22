import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

// The allowlist lives in obs-command, whose imports want the rest-api env set.
process.env.REST_API_URL ??= "http://127.0.0.1:1";
process.env.NODE_API_KEY ??= "test";
const { scopeClientFrame, scopeHello, MAX_CLIENT_FRAME_BYTES } = await import("./obs-scoped");

const auth = { challenge: "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY=", salt: "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=" };
const PASSWORD = "supersecretpassword";
const hello = { auth };
const count = (text: string, needle: string) => text.split(needle).length - 1;

function forwarded(frame: unknown, h: { auth: typeof auth | null } | null = hello) {
  const out = scopeClientFrame(frame, PASSWORD, h);
  if (!("forward" in out)) throw new Error(`expected forward, got ${JSON.stringify(out)}`);
  return out;
}

test("Hello with authentication: stripped, challenge remembered", () => {
  const msg = { op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1, authentication: auth } };
  const out = scopeHello(JSON.stringify(msg));
  expect(out?.auth).toEqual(auth);
  expect(JSON.parse(out!.frame)).toEqual({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1 } });
});

test("Hello without authentication: unchanged, no challenge", () => {
  const msg = { op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1 } };
  const out = scopeHello(JSON.stringify(msg));
  expect(out?.auth).toBeNull();
  expect(JSON.parse(out!.frame)).toEqual(msg);
});

test("non-Hello upstream frames are not touched", () => {
  expect(scopeHello(JSON.stringify({ op: 7, d: {} }))).toBeNull();
  expect(scopeHello("nope")).toBeNull();
  expect(scopeHello(new ArrayBuffer(2))).toBeNull();
});

test("Identify gets OIM's auth string, client's own is overwritten", () => {
  // Computed independently of the module, step by step per the obs-websocket v5 spec.
  const secret = createHash("sha256").update(PASSWORD + auth.salt).digest().toString("base64");
  const expected = createHash("sha256").update(secret + auth.challenge).digest().toString("base64");
  expect(expected).toBe("1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4="); // the obs-websocket protocol doc's example

  const identify = { op: 1, d: { rpcVersion: 1, authentication: "client-guess", eventSubscriptions: 4 } };
  const out = forwarded(JSON.stringify(identify));
  expect(JSON.parse(out.forward)).toEqual({ op: 1, d: { rpcVersion: 1, authentication: expected, eventSubscriptions: 4 } });
});

test("Identify without a challenge gets no auth string", () => {
  const out = forwarded(JSON.stringify({ op: 1, d: { rpcVersion: 1 } }), { auth: null });
  expect(JSON.parse(out.forward)).toEqual({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 4 } });
});

test("Identify event subscriptions are cut to Scenes", () => {
  const subs = (value: unknown) => {
    const d: Record<string, unknown> = { rpcVersion: 1 };
    if (value !== undefined) d.eventSubscriptions = value;
    return JSON.parse(forwarded(JSON.stringify({ op: 1, d })).forward).d.eventSubscriptions;
  };
  expect(subs(undefined)).toBe(4);
  expect(subs(1023)).toBe(4);
  expect(subs(4)).toBe(4);
  expect(subs("1023")).toBe(4);
});

test("Identify or Request before the Hello closes with 4403", () => {
  expect(scopeClientFrame(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication: "x" } }), PASSWORD, null)).toEqual({ close: 4403 });
  expect(scopeClientFrame(JSON.stringify({ op: 6, d: { requestType: "GetSceneList", requestId: "r" } }), PASSWORD, null)).toEqual({
    close: 4403,
  });
});

test("allowed request is forwarded as the validated JSON", () => {
  const msg = { op: 6, d: { requestType: "SetCurrentProgramScene", requestId: "r1", requestData: { sceneName: "A" } } };
  expect(forwarded(JSON.stringify(msg))).toEqual({ forward: JSON.stringify(msg), request: "SetCurrentProgramScene" });
  const list = { op: 6, d: { requestType: "GetSceneList", requestId: "r2" } };
  expect(forwarded(JSON.stringify(list))).toEqual({ forward: JSON.stringify(list), request: "GetSceneList" });
});

test("duplicate keys: OBS gets each key once, the values that were checked", () => {
  const raw =
    '{"op":8,"op":6,"d":{"requestType":"StopStream","requestId":"a"},"d":{"requestType":"GetSceneList","requestType":"GetSceneList","requestId":"b"}}';
  const out = forwarded(raw);
  expect(out.request).toBe("GetSceneList");
  for (const key of ['"op"', '"d"', '"requestType"', '"requestId"']) expect(count(out.forward, key)).toBe(1);
  expect(JSON.parse(out.forward)).toEqual({ op: 6, d: { requestType: "GetSceneList", requestId: "b" } });
});

test("refused request gets the exact op 7 reply", () => {
  const frame = JSON.stringify({ op: 6, d: { requestType: "StopStream", requestId: "r9" } });
  const out = scopeClientFrame(frame, PASSWORD, hello);
  if (!("reply" in out)) throw new Error("expected reply");
  expect(out.reply).toBe(
    '{"op":7,"d":{"requestType":"StopStream","requestId":"r9","requestStatus":{"result":false,"code":204,"comment":"request not allowed"}}}',
  );
});

test("RequestBatch, Reidentify and other ops close with 4403", () => {
  expect(scopeClientFrame(JSON.stringify({ op: 8, d: { requestId: "b", requests: [] } }), PASSWORD, hello)).toEqual({ close: 4403 });
  expect(scopeClientFrame(JSON.stringify({ op: 3, d: {} }), PASSWORD, hello)).toEqual({ close: 4403 });
  expect(scopeClientFrame(JSON.stringify({ op: 5, d: {} }), PASSWORD, hello)).toEqual({ close: 4403 });
});

test("binary frame, invalid JSON and an oversized frame close with 4400", () => {
  expect(scopeClientFrame(new ArrayBuffer(4), PASSWORD, hello)).toEqual({ close: 4400 });
  expect(scopeClientFrame(new Uint8Array([1, 2]), PASSWORD, hello)).toEqual({ close: 4400 });
  expect(scopeClientFrame("{not json", PASSWORD, hello)).toEqual({ close: 4400 });
  expect(scopeClientFrame("null", PASSWORD, hello)).toEqual({ close: 4400 });

  const sized = (n: number) => {
    const base = JSON.stringify({ op: 6, d: { requestType: "GetSceneList", requestId: "" } });
    return JSON.stringify({ op: 6, d: { requestType: "GetSceneList", requestId: "x".repeat(n - base.length) } });
  };
  expect(sized(MAX_CLIENT_FRAME_BYTES).length).toBe(MAX_CLIENT_FRAME_BYTES);
  expect("forward" in scopeClientFrame(sized(MAX_CLIENT_FRAME_BYTES), PASSWORD, hello)).toBe(true);
  expect(scopeClientFrame(sized(MAX_CLIENT_FRAME_BYTES + 1), PASSWORD, hello)).toEqual({ close: 4400 });
  // Counted in bytes, not characters.
  const multiByte = sized(MAX_CLIENT_FRAME_BYTES - 1000).replace("xxxxxxxxxx", "€".repeat(400));
  expect(multiByte.length).toBeLessThan(MAX_CLIENT_FRAME_BYTES);
  expect(scopeClientFrame(multiByte, PASSWORD, hello)).toEqual({ close: 4400 });
});
