import { createHash, timingSafeEqual } from "node:crypto";
import { readBearerToken } from "@repo/service-token/bearer";

// role=minecraft: a Minecraft server running the StreamWizard mod. The mod
// holds one long-lived key per server (config websocket.auth_token) and sends
// it as `Authorization: Bearer <key>` on every dial; it can't sign service
// tokens. ws-server holds only each key's SHA-256 (MINECRAFT_SERVER_KEYS), so
// no shared secret lives here, the same as WS_SERVICE_JWKS holds only public keys.

/** Server id → lowercase hex SHA-256 of that server's key. */
export type MinecraftServerKeys = Record<string, string>;

export function createMinecraftServerAuth(keys: MinecraftServerKeys | undefined) {
  const entries = Object.entries(keys ?? {}).map(([serverId, hash]) => ({ serverId, hash: Buffer.from(hash, "hex") }));

  return {
    /** False when this environment has no Minecraft servers, so the role answers 404. */
    configured(): boolean {
      return entries.length > 0;
    },

    /**
     * The server id the bearer key belongs to, or null. Compares the key's
     * hash against every entry in constant time, without stopping at a match.
     */
    authenticate(header: string | null): string | null {
      const key = readBearerToken(header);
      if (!key) return null;
      const given = createHash("sha256").update(key).digest();
      let match: string | null = null;
      for (const entry of entries) {
        if (timingSafeEqual(given, entry.hash) && match === null) match = entry.serverId;
      }
      return match;
    },
  };
}
