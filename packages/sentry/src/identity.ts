// Sentry only ever gets the StreamWizard user UUID (`userId`) to say who an
// error was about. Twitch ids, logins, Discord tags, names and emails stay
// out: they identify a person outside our own system, and viewers in them
// never signed up at all. Callers pass `userId`; this is the backstop for a
// key that slips through, and drops it from both the event and the console
// line (which Sentry Logs also stores).
const IDENTITY_KEYS = new Set([
  "broadcasterid",
  "broadcasteruserid",
  "broadcasterlogin",
  "broadcastername",
  "twitchid",
  "twitchuserid",
  "twitchlogin",
  "userlogin",
  "login",
  "username",
  "displayname",
  "email",
  "tag",
  "usertag",
  "membertag",
  "chatterid",
  "chatteruserid",
  "chatterlogin",
  "viewerid",
  "vieweruserid",
]);

export function isIdentityKey(key: string): boolean {
  return IDENTITY_KEYS.has(key.toLowerCase().replace(/[_-]/g, ""));
}

/** A copy of `extra` without identity keys; the same object when there are none. */
export function stripIdentityKeys(extra: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extra || !Object.keys(extra).some(isIdentityKey)) return extra;
  return Object.fromEntries(Object.entries(extra).filter(([key]) => !isIdentityKey(key)));
}
