/**
 * Reads a map that is keyed by words from chat. Plain indexing also finds what
 * every object inherits, so the word "constructor" would count as an emote.
 */
export function ownValue<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}
