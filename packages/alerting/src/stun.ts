import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import type { ProbeResult } from "./types";

// Minimal STUN (RFC 8489) Binding Request over UDP. A reply proves the STUN
// server answers on that port; we don't read the mapped address it returns.

const MAGIC_COOKIE = 0x2112a442;
const BINDING_REQUEST = 0x0001;
const BINDING_SUCCESS = 0x0101;
const HEADER_BYTES = 20;

/** 20-byte header with no attributes: type, length 0, magic cookie, transaction id. */
export function stunBindingRequest(transactionId: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt16BE(BINDING_REQUEST, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  transactionId.copy(header, 8);
  return header;
}

/** True when the datagram is a Binding Success Response to our transaction. */
export function isStunBindingSuccess(message: Buffer, transactionId: Buffer): boolean {
  if (message.length < HEADER_BYTES) return false;
  return (
    message.readUInt16BE(0) === BINDING_SUCCESS &&
    message.readUInt32BE(4) === MAGIC_COOKIE &&
    message.subarray(8, HEADER_BYTES).equals(transactionId)
  );
}

export function probeStun(id: string, host: string, port: number, timeoutMs: number): Promise<ProbeResult> {
  const started = performance.now();
  const transactionId = randomBytes(12);
  const socket = createSocket("udp4");

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve({ id, ok, error, latencyMs: performance.now() - started });
    };
    const timer = setTimeout(() => finish(false, `no STUN answer within ${timeoutMs} ms`), timeoutMs);

    socket.on("message", (message) => {
      if (isStunBindingSuccess(message, transactionId)) finish(true);
    });
    socket.on("error", (err) => finish(false, err.message));
    socket.send(stunBindingRequest(transactionId), port, host, (err) => {
      if (err) finish(false, err.message);
    });
  });
}
