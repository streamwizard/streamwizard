import { expect, test } from "bun:test";
import { Hono } from "hono";
import { bodyLimit } from "./body-limit";

const app = new Hono();
app.use("*", bodyLimit);
app.post("*", async (c) => c.json({ size: (await c.req.arrayBuffer()).byteLength }));

const MB = 1024 * 1024;

// A body of unknown length: no Content-Length header.
function chunked(bytes: number): RequestInit {
  let left = bytes;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left <= 0) return controller.close();
      const chunk = new Uint8Array(Math.min(MB, left));
      left -= chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return { method: "POST", body, headers: { "transfer-encoding": "chunked" } };
}

test("a body within the limit reaches the route", async () => {
  const res = await app.request("/instances", chunked(2 * MB));
  expect(await res.json()).toEqual({ size: 2 * MB });
});

test("refuses a larger body, with or without a declared length", async () => {
  const declared = await app.request("/instances", { method: "POST", body: "x", headers: { "content-length": String(11 * MB) } });
  expect(declared.status).toBe(413);
  const streamed = await app.request("/instances", chunked(11 * MB));
  expect(streamed.status).toBe(413);
  expect(await streamed.json()).toEqual({ error: "Request body too large" });
});

test("media uploads are not limited here", async () => {
  const res = await app.request("/instances/i-1/files?path=a.mp4", chunked(11 * MB));
  expect(await res.json()).toEqual({ size: 11 * MB });
});
