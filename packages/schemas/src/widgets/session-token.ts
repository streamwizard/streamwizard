import { isGuid } from "../ids";

/**
 * A custom widget's own credential for the widget API (`/api/widgets/state`,
 * `/api/widgets/user-state`, `/api/twitch/*` on the overlay origin).
 *
 * The page that embeds the widget holds the scene's subscriber token and
 * derives this from it: an HMAC-SHA-256, keyed with the scene token, over the
 * scene id and the id of the one placed item the widget is. The widget's
 * script gets this token and never the scene token. The API looks the scene up
 * by the id in the token and checks the HMAC against that scene's current
 * token, so a widget token stops working when the overlay URL is reset.
 *
 * Shape: `swi.<scene id>.<item id, or "-">.<64 hex>`. "-" is a preview of a
 * widget that isn't placed yet: it has no item state to reach.
 *
 * WebCrypto only, so the same code runs in the browser (the overlay page and
 * the editor) and on the server that checks it.
 */

const PREFIX = "swi";
const NO_ITEM = "-";
const MAX_LENGTH = 160;
/** The scene token and the HMAC have the same shape: 32 bytes as lowercase hex. */
const HEX_64 = /^[0-9a-f]{64}$/;

/** Ids are compared as text, so only the lowercase form the database prints counts. */
function isLowercaseId(value: string | undefined): value is string {
  return value !== undefined && isGuid(value) && value === value.toLowerCase();
}

export interface WidgetSessionTokenParts {
  sceneId: string;
  /** null: a widget that isn't a placed item yet. */
  itemId: string | null;
  /** The HMAC, as lowercase hex. */
  mac: string;
}

/** The parts of a token in the right shape, or null. Says nothing about whether it is genuine. */
export function parseWidgetSessionToken(token: unknown): WidgetSessionTokenParts | null {
  if (typeof token !== "string" || token.length > MAX_LENGTH) return null;
  const [prefix, sceneId, item, mac, ...rest] = token.split(".");
  if (prefix !== PREFIX || rest.length > 0) return null;
  if (!isLowercaseId(sceneId) || mac === undefined || !HEX_64.test(mac)) return null;
  if (item !== NO_ITEM && !isLowercaseId(item)) return null;
  return { sceneId, itemId: item === NO_ITEM ? null : item, mac };
}

function signedText(sceneId: string, itemId: string | null): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`streamwizard-widget-session:v1:${sceneId}:${itemId ?? NO_ITEM}`);
}

function hmacKey(sceneToken: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(sceneToken), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * The widget token for one placed item (or, with `itemId` null, for a widget
 * that isn't placed yet). Null when an input isn't in its format, or when the
 * page has no WebCrypto (a page that isn't served over HTTPS or from localhost).
 */
export async function deriveWidgetSessionToken(
  sceneToken: string,
  sceneId: string,
  itemId: string | null,
): Promise<string | null> {
  if (!HEX_64.test(sceneToken) || !isLowercaseId(sceneId)) return null;
  if (itemId !== null && !isLowercaseId(itemId)) return null;
  if (!globalThis.crypto?.subtle) return null;
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(sceneToken, "sign"), signedText(sceneId, itemId));
  return `${PREFIX}.${sceneId}.${itemId ?? NO_ITEM}.${toHex(new Uint8Array(mac))}`;
}

/** Whether `parts` was derived from this scene token. The comparison is WebCrypto's, in constant time. */
export async function isWidgetSessionTokenOf(parts: WidgetSessionTokenParts, sceneToken: string): Promise<boolean> {
  if (!HEX_64.test(sceneToken) || !globalThis.crypto?.subtle) return false;
  return crypto.subtle.verify(
    "HMAC",
    await hmacKey(sceneToken, "verify"),
    fromHex(parts.mac),
    signedText(parts.sceneId, parts.itemId),
  );
}
