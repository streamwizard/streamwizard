import { NODE_TOKEN_SIGNERS } from "@repo/node-token";
import { z } from "zod";

// NODE_TOKEN_PUBLIC_JWKS, checked before it can reach a node: Ed25519 public
// keys only, each with the kid its signer puts in the token header and that
// signer's name in svc (@repo/node-token, src/policy.ts). A key carrying "d" is
// private material and is refused outright. A key without svc is still
// accepted, so keys made before svc existed don't stop the service; it becomes
// required once every environment names its signers (@repo/node-token README).
export const nodeTokenJwksSchema = z.object({
  keys: z
    .array(
      z
        .object({
          kty: z.literal("OKP"),
          crv: z.literal("Ed25519"),
          x: z.string().min(1),
          kid: z.string().min(1),
          svc: z.enum(NODE_TOKEN_SIGNERS).optional(),
        })
        .passthrough()
        .refine((key) => !("d" in key), "private key material"),
    )
    .min(1)
    .refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length, "duplicate kid"),
});

export type NodeTokenJwks = z.infer<typeof nodeTokenJwksSchema>;

export function parseNodeTokenJwks(raw: string): NodeTokenJwks | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = nodeTokenJwksSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** The kids (public) of the keys that don't name their signer yet. */
export function kidsWithoutSigner(jwks: NodeTokenJwks | null): string[] {
  return jwks?.keys.filter((key) => key.svc === undefined).map((key) => key.kid) ?? [];
}
