/** An account that got stored by typing its name: its Twitch id, and what the setting held before. */
export type TypedAccount = { id: string; before: unknown };

/** Notes an account found for the typed name. A second find in a row still remembers what was there first. */
export function foundAccount(last: TypedAccount | null, stored: unknown, id: string): TypedAccount {
  return { id, before: last && last.id === stored ? last.before : stored };
}

/**
 * Whether typing on takes back the account stored for the name typed so far:
 * "friend" is an account on the way to "friendlyguy", but not the one meant.
 * Anything stored by other means since (an undo) stays.
 */
export function isTakenBack(last: TypedAccount | null, stored: unknown, name: string, nextName: string): last is TypedAccount {
  return last !== null && last.id === stored && name.trim() !== nextName.trim();
}
