import type { BuiltMessage } from "@repo/discord-message";
import { findTextBlock, withEachText } from "@repo/discord-message/welcome";
import { TtlCache } from "@repo/ttl-cache";

/** Which text went out last, by server and feature. After a restart nobody minds that the first one is any of them. */
const last = new TtlCache<string>({ ttlMs: 7 * 24 * 60 * 60_000, maxEntries: 5000 });

/** The message with one of its texts, picked at random but never the same twice in a row. With one text it is just the message. */
export function nextText(key: string, message: BuiltMessage, texts: readonly string[]): BuiltMessage {
  const all = withEachText(message, texts);
  const textOf = (one: BuiltMessage) => findTextBlock(one)?.description ?? "";
  const others = all.filter((one) => textOf(one) !== last.get(key));
  const picked = others[Math.floor(Math.random() * others.length)] ?? message;
  if (all.length > 1) last.set(key, textOf(picked));
  return picked;
}
