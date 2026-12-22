import { z } from "zod";

// The token keyring. Other reads of process.env in this package (the Supabase
// clients) still sit in their own files; move them here when you touch them.

const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "key ids are 1-32 characters of A-Z, a-z, 0-9, _ or -");

const tokenKeySchema = z.object({
  /** The original key. Decrypts every ciphertext that carries no key id. */
  TOKEN_ENCRYPTION_KEY: z.string().trim().min(1).optional(),
  /** Extra keys, as `id:hex` pairs separated by commas: `2027a:<64 hex>,2027b:<64 hex>`. */
  TOKEN_ENCRYPTION_KEYS: z.string().trim().min(1).optional(),
  /** The id of the key new ciphertexts are written with. Unset: the original key. */
  TOKEN_ENCRYPTION_KEY_ID: keyId.optional(),
});

export type TokenKeyEnv = z.infer<typeof tokenKeySchema>;

/** Reads the keyring variables. Parsed on use, not at import, so apps that
 *  never encrypt or decrypt don't need them. */
export function readTokenKeyEnv(): TokenKeyEnv {
  const parsed = tokenKeySchema.safeParse({
    TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY || undefined,
    TOKEN_ENCRYPTION_KEYS: process.env.TOKEN_ENCRYPTION_KEYS || undefined,
    TOKEN_ENCRYPTION_KEY_ID: process.env.TOKEN_ENCRYPTION_KEY_ID || undefined,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid ${String(issue?.path[0] ?? "token key")}: ${issue?.message ?? "bad value"}`);
  }
  return parsed.data;
}

