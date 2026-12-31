import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type TLSSocket } from "node:tls";
import { createProxmoxClient } from "./client";

type Certificate = { cert: string; key: string; fingerprint: string };

const TOKEN = "PVEAPIToken=reader@pve!test=SECRET";
const json = (body: string) => `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`;

/** Certificates made for this run, all for a name the tests never connect to. */
function makeCertificates(): Record<"own" | "other" | "issued", Certificate> {
  const dir = mkdtempSync(join(tmpdir(), "proxmox-pinning-"));
  const make = (name: string, ...extra: string[]): Certificate => {
    const [cert, key] = [join(dir, `${name}.crt`), join(dir, `${name}.key`)];
    const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}.example`, "-keyout", key, "-out", cert];
    const run = Bun.spawnSync(["openssl", ...args, ...extra]);
    if (!run.success) throw new Error(`openssl failed: ${run.stderr.toString()}`);
    const pem = readFileSync(cert, "utf8");
    return { cert: pem, key: readFileSync(key, "utf8"), fingerprint: new X509Certificate(pem).fingerprint256 };
  };
  try {
    const own = make("own");
    // Signed by another certificate, like the ones a Proxmox VE cluster makes.
    const issued = make("issued", "-CA", join(dir, "own.crt"), "-CAkey", join(dir, "own.key"));
    return { own, other: make("other"), issued };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

let certificates: ReturnType<typeof makeCertificates>;
const stops: (() => void)[] = [];

/** A TLS server that keeps every byte it could read, so a leaked token shows. */
async function startServer({ cert, key }: Certificate, answer: (socket: TLSSocket) => void = (socket) => socket.write(json('{"data":"ok"}')), port = 0) {
  let received = "";
  const sockets = new Set<TLSSocket>();
  const server = createServer({ cert, key }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      received += chunk.toString();
      if (received.endsWith("\r\n\r\n")) answer(socket);
    });
  });
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  stops.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, received: () => received };
}

const clientFor = (port: number, fingerprint?: string, { host = "127.0.0.1", timeoutMs = 2_000 } = {}) =>
  createProxmoxClient({ baseUrl: `https://${host}:${port}`, authorization: TOKEN, label: "pve1", timeoutMs, fingerprint });

beforeAll(() => {
  certificates = makeCertificates();
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe("a client with a fingerprint", () => {
  it.each(["127.0.0.1", "localhost"])("accepts that certificate on %s, a name it isn't for", async (host) => {
    const server = await startServer(certificates.own);
    const client = clientFor(server.port, certificates.own.fingerprint, { host });
    expect(await client.get<string>("/version", { full: true })).toBe("ok");
    expect(server.received()).toContain("GET /api2/json/version?full=1 HTTP/1.1");
    expect(server.received()).toContain(`Authorization: ${TOKEN}`);
  });

  it("accepts the fingerprint without colons and in lowercase", async () => {
    const server = await startServer(certificates.own);
    expect(await clientFor(server.port, certificates.own.fingerprint.replaceAll(":", "").toLowerCase()).get<string>("/version")).toBe("ok");
  });

  it("accepts a certificate another one signed", async () => {
    const server = await startServer(certificates.issued);
    expect(await clientFor(server.port, certificates.issued.fingerprint).get<string>("/version")).toBe("ok");
  });

  it.each(["other", "issued"] as const)("refuses the %s certificate before it sends the token", async (shown) => {
    const server = await startServer(certificates[shown]);
    const call = clientFor(server.port, certificates.own.fingerprint).get("/version");
    await expect(call).rejects.toThrow("pve1 GET /version: the server's certificate doesn't match the fingerprint");
    expect(server.received()).toBe("");
  });

  it("checks again on every request", async () => {
    const server = await startServer(certificates.own);
    const client = clientFor(server.port, certificates.own.fingerprint);
    await client.get("/version");
    stops.splice(0).forEach((stop) => stop());

    // The same address, now with another certificate.
    const replaced = await startServer(certificates.other, undefined, server.port);
    await expect(client.get("/version")).rejects.toThrow("doesn't match");
    expect(replaced.received()).toBe("");
  });

  it("refuses everything when the fingerprint is empty", async () => {
    const server = await startServer(certificates.own);
    await expect(clientFor(server.port, "").get("/version")).rejects.toThrow("doesn't match");
    expect(server.received()).toBe("");
  });

  it("passes on an error status with the reason", async () => {
    const server = await startServer(certificates.own, (socket) => socket.write("HTTP/1.1 403 Permission check failed\r\nContent-Length: 0\r\n\r\n"));
    await expect(clientFor(server.port, certificates.own.fingerprint).get("/nodes")).rejects.toMatchObject({
      status: 403,
      message: "pve1 GET /nodes: HTTP 403 Permission check failed",
    });
  });

  it("doesn't follow a redirect", async () => {
    const elsewhere = await startServer(certificates.own);
    const server = await startServer(certificates.own, (socket) =>
      socket.write(`HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1:${elsewhere.port}/\r\nContent-Length: 0\r\n\r\n`),
    );
    await expect(clientFor(server.port, certificates.own.fingerprint).get("/version")).rejects.toMatchObject({ status: 302 });
    expect(elsewhere.received()).toBe("");
  });

  it("times out on a server that never answers, and on one that stops halfway", async () => {
    const silent = await startServer(certificates.own, () => {});
    const client = clientFor(silent.port, certificates.own.fingerprint, { timeoutMs: 200 });
    await expect(client.get("/version")).rejects.toThrow("pve1 GET /version: timed out after 0.2s");

    const halfway = await startServer(certificates.own, (socket) => socket.write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc"));
    const raw = clientFor(halfway.port, certificates.own.fingerprint, { timeoutMs: 200 }).getRaw("/file", {}, { maxBytes: 100 });
    await expect(raw).rejects.toThrow("pve1 GET /file: timed out after 0.2s");
  });

  it("reads a raw body and stops past the limit", async () => {
    const body = "x".repeat(200_000);
    const answer = (socket: TLSSocket) => socket.end(`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n${body}`);
    const whole = await startServer(certificates.own, answer);
    expect((await clientFor(whole.port, certificates.own.fingerprint).getRaw("/file", {}, { maxBytes: 200_000 })).byteLength).toBe(200_000);

    const tooLong = await startServer(certificates.own, answer);
    const raw = clientFor(tooLong.port, certificates.own.fingerprint).getRaw("/file", {}, { maxBytes: 1_000 });
    await expect(raw).rejects.toThrow("over the 1000 byte limit");
  });

  it("reports a server that isn't there", async () => {
    const server = await startServer(certificates.own);
    stops.splice(0).forEach((stop) => stop());
    await expect(clientFor(server.port, certificates.own.fingerprint).get("/version")).rejects.toMatchObject({ name: "ProxmoxApiError", status: null });
  });
});

describe("a client without a fingerprint", () => {
  it("keeps the normal checks, also after a pinned request to the same server", async () => {
    const server = await startServer(certificates.own);
    await clientFor(server.port, certificates.own.fingerprint).get("/version");
    const before = server.received();

    await expect(clientFor(server.port).get("/version")).rejects.toMatchObject({ name: "ProxmoxApiError", status: null });
    expect(server.received()).toBe(before);
  });
});
