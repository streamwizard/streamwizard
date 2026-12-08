import { NODE_TOKEN_SIGNERS } from "@repo/node-token/policy";
import { z } from "zod";

// NODE_TOKEN_PUBLIC_JWKS, checked before it can reach a node: Ed25519 public
// keys only, each with the kid its signer puts in the token header and the
// signer's name in svc (verifiers accept from a key only what that signer may
// sign, @repo/node-token/policy). A key carrying "d" is private material and
// is refused outright.
export const nodeTokenJwksSchema = z.object({
  keys: z
    .array(
      z
        .object({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: z.string().min(1), kid: z.string().min(1), svc: z.enum(NODE_TOKEN_SIGNERS) })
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
