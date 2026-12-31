import { request, type IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { connect, type TLSSocket } from "node:tls";
import { normalizeFingerprint } from "./fingerprint";

export type ProxmoxFetch = (url: URL, init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

/** The host as a socket wants it: an IPv6 address without its brackets. */
const socketHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

/**
 * Opens a TLS connection and gives it back only when the server showed the
 * pinned certificate. The fingerprint takes the place of the usual checks, so
 * the name, the issuer and the end date of the certificate don't count.
 */
function connectPinned(url: URL, fingerprint: string, signal: AbortSignal): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const host = socketHost(url);
    const socket = connect({
      host,
      port: Number(url.port || 443),
      servername: isIP(host) ? undefined : host,
      // For this connection only; the check below replaces it.
      rejectUnauthorized: false,
    });
    signal.addEventListener("abort", () => socket.destroy(signal.reason), { once: true });
    // `on`, not `once`: a socket error nobody listens to would stop the process.
    socket.on("error", reject);
    socket.once("close", () => reject(new Error("the connection closed before it was secure")));
    socket.once("secureConnect", () => {
      const shown = socket.getPeerCertificate().fingerprint256;
      if (shown && normalizeFingerprint(shown) === fingerprint) return resolve(socket);
      reject(new Error("the server's certificate doesn't match the fingerprint"));
      socket.destroy();
    });
  });
}

/**
 * A GET that sends its headers, so the API token, only after the server showed
 * the certificate with this fingerprint. Each request opens its own connection
 * and a redirect is not followed.
 *
 * Not done with `fetch`: on Bun 1.4.2 it never calls `checkServerIdentity`
 * when `rejectUnauthorized` is false, so any certificate would pass. This works
 * the same on Bun and Node.
 */
export function createPinnedFetch(rawFingerprint: string): ProxmoxFetch {
  const fingerprint = normalizeFingerprint(rawFingerprint);

  return async (url, { method, headers, signal }) => {
    signal.throwIfAborted();
    const socket = await connectPinned(url, fingerprint, signal);

    return new Promise((resolve, reject) => {
      const onResponse = (res: IncomingMessage) => {
        // Reading the body then fails with the reason, such as the timeout.
        signal.addEventListener("abort", () => res.destroy(signal.reason), { once: true });
        try {
          resolve(
            new Response(Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>, {
              status: res.statusCode,
              statusText: res.statusMessage,
              headers: Object.entries(res.headers).map(([name, value]): [string, string] => [name, String(value)]),
            }),
          );
        } catch (error) {
          res.destroy();
          reject(error);
        }
      };

      request(
        { method, headers, host: socketHost(url), port: url.port || 443, path: `${url.pathname}${url.search}`, createConnection: () => socket },
        onResponse,
      )
        .on("error", reject)
        .end();
    });
  };
}
