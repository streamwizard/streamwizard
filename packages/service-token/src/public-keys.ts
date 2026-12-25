import { createHash } from "node:crypto";
import { z } from "zod";
import { isServiceName } from "./policy";
import type { ServiceJwk } from "./signing-jwk";

// The public keys of our services as one line of text, for the apps that check
// tokens: `web-admin.<key>,rest-api.<key>`. A service can be in it twice, while
// it changes to another key.

/** The `kid` of an Ed25519 public key: its RFC 7638 thumbprint, as scripts/generate-keys.ts makes it too. */
export function publicKeyId(x: string): string {
  return createHash("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`).digest("base64url");
}

/** The keys of the old JSON list and of SERVICE_PUBLIC_KEYS together, for as long as both exist. */
export function allServiceKeys(
  ...lists: ({ keys: ServiceJwk[] } | null | undefined)[]
): { keys: ServiceJwk[] } | undefined {
  const byKid = new Map(lists.flatMap((list) => list?.keys ?? []).map((key) => [key.kid, key]));
  return byKid.size > 0 ? { keys: [...byKid.values()] } : undefined;
}

/** SERVICE_PUBLIC_KEYS for an app's env schema, as the key set createServiceAuth takes. */
export const servicePublicKeys = z.string().transform((raw, ctx): { keys: ServiceJwk[] } => {
  const keys: ServiceJwk[] = [];
  for (const entry of raw.split(",").map((part) => part.trim())) {
    const [service, x, ...rest] = entry.split(".");
    if (!isServiceName(service) || !x || !/^[A-Za-z0-9_-]{43}$/.test(x) || rest.length > 0) {
      ctx.addIssue({ code: "custom", message: "must be <service>.<public key>, with commas in between" });
      return z.NEVER;
    }
    keys.push({ kty: "OKP", crv: "Ed25519", x, kid: publicKeyId(x), svc: service });
  }
  return { keys };
});
