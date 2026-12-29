/**
 * Puts a photo together from the small pieces a phone sends. The phone sends
 * them slowly, because its stream needs the connection more, and goes on where
 * it stopped after a break.
 *
 * In-memory and per process. After a restart, or on another replica, `have` is
 * 0 again and the phone starts over; it ends with one piece that holds the
 * whole photo, which works anywhere.
 */

/** A Full HD photo is about 100 KB; the phone makes a larger one smaller. */
export const MAX_PHOTO_BYTES = 1024 * 1024;
const KEPT_MS = 10 * 60_000;
/** Photos on their way at the same time: of one user, whose phone sends one at a time, and of everybody. */
const MAX_PER_USER = 4;
const MAX_OPEN = 100;

type Pieces = { userId: string; bytes: Uint8Array; have: number; at: number };

export type AddPieceResult = { have: number; photo: Uint8Array | null } | "invalid" | "busy";

export class PhotoPieces {
  private readonly open = new Map<string, Pieces>();

  constructor(private readonly now: () => number = Date.now) {}

  /** `photo` is the whole photo once its last piece is in; it stays until `forget`, so saving it can be tried again. */
  add(piece: { userId: string; photoId: string; from: number; size: number; bytes: Uint8Array }): AddPieceResult {
    const { userId, photoId, from, size, bytes } = piece;
    if (size < 1 || size > MAX_PHOTO_BYTES || from < 0 || from + bytes.byteLength > size) return "invalid";
    const now = this.now();
    for (const [id, { at }] of this.open) if (now - at > KEPT_MS) this.open.delete(id);
    let pieces = this.open.get(photoId);
    if (pieces && (pieces.userId !== userId || pieces.bytes.byteLength !== size)) return "invalid";
    if (!pieces) {
      if (from > 0) return { have: 0, photo: null };
      const ofUser = [...this.open.values()].filter((other) => other.userId === userId).length;
      if (ofUser >= MAX_PER_USER || this.open.size >= MAX_OPEN) return "busy";
      pieces = { userId, bytes: new Uint8Array(size), have: 0, at: now };
      this.open.set(photoId, pieces);
    }
    pieces.at = now;
    // A piece that was in already, or partly, is fine; one that leaves a gap isn't kept.
    if (from <= pieces.have && from + bytes.byteLength > pieces.have) {
      pieces.bytes.set(bytes, from);
      pieces.have = from + bytes.byteLength;
    }
    return { have: pieces.have, photo: pieces.have === size ? pieces.bytes : null };
  }

  forget(photoId: string): void {
    this.open.delete(photoId);
  }
}

const text = (bytes: Uint8Array, from: number) => String.fromCharCode(...bytes.subarray(from, from + 4));

/** A whole WebP, by its header: what a browser needs to see before it takes the file for one. */
export function isWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20 || text(bytes, 0) !== "RIFF" || text(bytes, 8) !== "WEBP") return false;
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true) + 8;
  return length === bytes.byteLength && ["VP8 ", "VP8L", "VP8X"].includes(text(bytes, 12));
}
