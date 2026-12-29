import { NodeHttpHandler } from "@smithy/node-http-handler";
import { Readable } from "node:stream";

// Gives up on storage that keeps a connection open but stops sending. A large
// transfer over a slow line may take as long as it needs: only the time in
// which nothing moves counts.
//
// The SDK's own `socketTimeout` can't do this. From 6 seconds up it is only
// set 3 seconds into a request and dropped once the headers are in, so a body
// that stops halfway waits forever. `requestTimeout` only logs a warning by
// default, and otherwise also ends a large upload that is still moving.
// `connectionTimeout` does work on Bun, so that one is used.

type Handle = NodeHttpHandler["handle"];

export interface StorageTimeouts {
  /** How long connecting may take. */
  connectMs: number;
  /** How long storage may go without sending, or taking, a single byte. */
  idleMs: number;
}

// Small enough that a slow upload shows it is moving well within idleMs.
const UPLOAD_CHUNK_BYTES = 64 * 1024;

function idleError(idleMs: number): Error {
  // The SDK tries a request again after an error with this name.
  return Object.assign(new Error(`storage sent nothing for ${idleMs} ms`), { name: "TimeoutError" });
}

/** The same bytes in small pieces. Calls `onTaken` each time the connection takes one. */
function inPieces(body: Uint8Array, onTaken: () => void): Readable {
  let position = 0;
  return new Readable({
    read() {
      onTaken();
      const piece = body.subarray(position, position + UPLOAD_CHUNK_BYTES);
      position += piece.byteLength;
      this.push(piece.byteLength > 0 ? piece : null);
    },
  });
}

/**
 * `body`, but it fails when the next bytes take longer than `idleMs`. The time
 * the reader itself needs (a slow disk) doesn't count.
 */
function failWhenIdle(body: Readable, idleMs: number): Readable {
  const chunks = body[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watched = new Readable({
    read() {
      timer = setTimeout(() => this.destroy(idleError(idleMs)), idleMs);
      chunks.next().then(
        ({ done, value }) => {
          clearTimeout(timer);
          this.push(done ? null : value);
        },
        (err) => this.destroy(err),
      );
    },
    destroy(err, callback) {
      clearTimeout(timer);
      body.destroy();
      callback(err);
    },
  });
  // Also when it breaks before anyone reads.
  body.once("error", (err) => watched.destroy(err));
  return watched;
}

/** The SDK's HTTP handler with a limit on how long nothing may move, in both directions. */
export class StorageRequestHandler extends NodeHttpHandler {
  readonly timeouts: StorageTimeouts;

  constructor(timeouts: StorageTimeouts) {
    super({ connectionTimeout: timeouts.connectMs });
    this.timeouts = timeouts;
  }

  override async handle(...[request, options]: Parameters<Handle>): ReturnType<Handle> {
    const { idleMs } = this.timeouts;
    const idle = new AbortController();
    const timer = setTimeout(() => idle.abort(), idleMs);
    const callerSignal = options?.abortSignal as AbortSignal | undefined;
    const abortSignal = callerSignal ? AbortSignal.any([callerSignal, idle.signal]) : idle.signal;

    // Every upload here hands over bytes, a part of a large one included. A
    // copy of the request, because the SDK sends the original again on a retry.
    const sent =
      request.body instanceof Uint8Array && request.body.byteLength > 0
        ? Object.assign(Object.create(Object.getPrototypeOf(request)), request, { body: inPieces(request.body, () => timer.refresh()) })
        : request;

    try {
      const { response } = await super.handle(sent, { ...options, abortSignal });
      if (response.body instanceof Readable) response.body = failWhenIdle(response.body, idleMs);
      return { response };
    } catch (err) {
      throw idle.signal.aborted ? idleError(idleMs) : err;
    } finally {
      clearTimeout(timer);
    }
  }
}
