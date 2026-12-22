import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { readTokenKeyEnv, type TokenKeyEnv } from "./env";

/**
 * AES-256-GCM for secrets at rest (OAuth tokens, node keys, OBS and VNC
 * passwords, ingest output keys), with a keyring so the key can be rotated.
 *
 * The key id travels inside the stored ciphertext as `<keyId>:<base64>`.
 * Base64 has no `:`, so a ciphertext without one is from before versioning and
 * belongs to the original key, TOKEN_ENCRYPTION_KEY. While new writes still use
 * that key (TOKEN_ENCRYPTION_KEY_ID unset) they stay unprefixed too, so the
 * stored format only changes once a rotation starts.
 *
 * Rotation: add the new key to TOKEN_ENCRYPTION_KEYS in every app that
 * decrypts and deploy; then set TOKEN_ENCRYPTION_KEY_ID to it and deploy. New
 * writes use the new key, old rows keep decrypting with the old one, and
 * `needsReencryption` plus rest-api's `reencrypt-secrets` script move the rest
 * over before the old key is removed.
 */

/** Encrypted token structure */
export interface EncryptedToken {
    ciphertext: string;
    iv: string;
    authTag: string;
}

/** The id of the original, unprefixed key in errors and reports. */
const LEGACY_TOKEN_KEY_ID = "legacy";

interface Keyring {
    keys: Map<string, Buffer>;
    currentId: string;
}

let cached: { raw: string; ring: Keyring } | null = null;

function parseKey(name: string, hex: string): Buffer {
    const key = Buffer.from(hex, "hex");
    if (key.length !== 32) throw new Error(`${name} must be 32 bytes (64 hex characters)`);
    return key;
}

function buildKeyring(env: TokenKeyEnv): Keyring {
    const keys = new Map<string, Buffer>();
    if (env.TOKEN_ENCRYPTION_KEY) {
        keys.set(LEGACY_TOKEN_KEY_ID, parseKey("TOKEN_ENCRYPTION_KEY", env.TOKEN_ENCRYPTION_KEY));
    }
    for (const entry of (env.TOKEN_ENCRYPTION_KEYS ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
        const sep = entry.indexOf(":");
        const id = sep > 0 ? entry.slice(0, sep) : "";
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || id === LEGACY_TOKEN_KEY_ID) {
            throw new Error("TOKEN_ENCRYPTION_KEYS entries must look like <id>:<64 hex>, with an id other than legacy");
        }
        if (keys.has(id)) throw new Error(`TOKEN_ENCRYPTION_KEYS lists key ${id} twice`);
        keys.set(id, parseKey(`TOKEN_ENCRYPTION_KEYS (${id})`, entry.slice(sep + 1)));
    }

    const currentId = env.TOKEN_ENCRYPTION_KEY_ID ?? LEGACY_TOKEN_KEY_ID;
    if (!keys.has(currentId)) {
        throw new Error(
            currentId === LEGACY_TOKEN_KEY_ID
                ? "TOKEN_ENCRYPTION_KEY is not set"
                : `TOKEN_ENCRYPTION_KEY_ID ${currentId} is not in TOKEN_ENCRYPTION_KEYS`,
        );
    }
    return { keys, currentId };
}

/** Parsed on first use and again only when the variables change. */
function keyring(): Keyring {
    const env = readTokenKeyEnv();
    const raw = `${env.TOKEN_ENCRYPTION_KEY ?? ""}|${env.TOKEN_ENCRYPTION_KEYS ?? ""}|${env.TOKEN_ENCRYPTION_KEY_ID ?? ""}`;
    if (cached?.raw !== raw) cached = { raw, ring: buildKeyring(env) };
    return cached.ring;
}

function splitCiphertext(stored: string): { keyId: string; body: string } {
    const sep = stored.indexOf(":");
    if (sep < 0) return { keyId: LEGACY_TOKEN_KEY_ID, body: stored };
    return { keyId: stored.slice(0, sep), body: stored.slice(sep + 1) };
}

/** The id of the key a stored ciphertext was written with. */
export function tokenKeyId(ciphertext: string): string {
    return splitCiphertext(ciphertext).keyId;
}

/** True when the ciphertext was written with a key other than the current one. */
export function needsReencryption(ciphertext: string): boolean {
    return tokenKeyId(ciphertext) !== keyring().currentId;
}

/**
 * Encrypts a plaintext token with the current key (AES-256-GCM).
 *
 * @returns base64 IV and tag, and the ciphertext prefixed with the key id
 *  (no prefix while the original key is current).
 */
export function encryptToken(plaintext: string): EncryptedToken {
    const { keys, currentId } = keyring();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keys.get(currentId)!, iv);

    let body = cipher.update(plaintext, "utf8", "base64");
    body += cipher.final("base64");

    return {
        ciphertext: currentId === LEGACY_TOKEN_KEY_ID ? body : `${currentId}:${body}`,
        iv: iv.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64"),
    };
}

/**
 * Decrypts a stored token with the key its ciphertext names.
 *
 * @throws Error if that key isn't configured or decryption fails (wrong key,
 *  tampered data). The message names the key id, never key material.
 */
export function decryptToken(ciphertext: string, iv: string, authTag: string): string {
    const { keyId, body } = splitCiphertext(ciphertext);
    const key = keyring().keys.get(keyId);
    if (!key) throw new Error(`Token encryption key ${keyId} is not configured`);

    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(authTag, "base64"));

    let plaintext = decipher.update(body, "base64", "utf8");
    plaintext += decipher.final("utf8");
    return plaintext;
}
