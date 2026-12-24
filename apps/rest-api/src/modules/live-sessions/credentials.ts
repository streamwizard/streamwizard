import { randomBytes } from "node:crypto";
import { wireIdSchema } from "@/modules/live-sessions/schemas";

// What a live session is known by: the wire id in the header of every packet,
// and the secret that the phone (or plugin) and the ingest node derive their
// keys from (crates/protocol). Nothing is derived here.

/** A random wire id: 16 lowercase hex characters, never all zero. */
export function newWireId(): string {
  for (;;) {
    const id = parseWireId(randomBytes(8).toString("hex"));
    if (id) return id;
  }
}

/** 32 random bytes as base64url without padding (43 characters). */
export function newSessionSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** The session id from a path, or null when it isn't a wire id. */
export function parseWireId(value: string | undefined): string | null {
  return wireIdSchema.safeParse(value).data ?? null;
}
