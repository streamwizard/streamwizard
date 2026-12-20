import { afterEach, describe, expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import { isStunBindingSuccess, probeStun, stunBindingRequest } from "./stun";

let server: Socket | undefined;

afterEach(() => {
  server?.close();
  server = undefined;
});

/** A loopback UDP server; `reply` turns each request into the answer (or none). */
function startServer(reply: (request: Buffer) => Buffer | undefined): Promise<number> {
  const socket = createSocket("udp4");
  server = socket;
  socket.on("message", (request, remote) => {
    const answer = reply(request);
    if (answer) socket.send(answer, remote.port, remote.address);
  });
  return new Promise((resolve) => socket.bind(0, "127.0.0.1", () => resolve(socket.address().port)));
}

/** Echo the request back as a Binding Success Response (type 0x0101). */
function successFor(request: Buffer): Buffer {
  const answer = Buffer.from(request);
  answer.writeUInt16BE(0x0101, 0);
  return answer;
}

describe("STUN message helpers", () => {
  const tid = Buffer.alloc(12, 7);

  test("the binding request is a bare 20-byte header with the magic cookie", () => {
    const req = stunBindingRequest(tid);
    expect(req.length).toBe(20);
    expect(req.readUInt16BE(0)).toBe(0x0001);
    expect(req.readUInt16BE(2)).toBe(0);
    expect(req.readUInt32BE(4)).toBe(0x2112a442);
    expect(req.subarray(8).equals(tid)).toBe(true);
  });

  test("only a success response with our transaction id counts", () => {
    const ok = successFor(stunBindingRequest(tid));
    expect(isStunBindingSuccess(ok, tid)).toBe(true);
    expect(isStunBindingSuccess(ok, Buffer.alloc(12, 8))).toBe(false);
    expect(isStunBindingSuccess(stunBindingRequest(tid), tid)).toBe(false);
    expect(isStunBindingSuccess(ok.subarray(0, 10), tid)).toBe(false);
  });
});

describe("probeStun", () => {
  test("is ok when the server answers the binding request", async () => {
    const port = await startServer(successFor);
    const result = await probeStun("mesh:stun", "127.0.0.1", port, 2000);
    expect(result.ok).toBe(true);
    expect(result.id).toBe("mesh:stun");
  });

  test("fails after the timeout when nothing answers", async () => {
    const port = await startServer(() => undefined);
    const result = await probeStun("mesh:stun", "127.0.0.1", port, 200);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no STUN answer");
  });

  test("ignores a reply for another transaction", async () => {
    const port = await startServer((req) => {
      const answer = successFor(req);
      answer[19] = (answer[19] ?? 0) ^ 0xff;
      return answer;
    });
    const result = await probeStun("mesh:stun", "127.0.0.1", port, 200);
    expect(result.ok).toBe(false);
  });
});
