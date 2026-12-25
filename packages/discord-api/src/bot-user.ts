/**
 * The bot's own user id: a bot token starts with it, in base64. Null for no
 * token, or one that doesn't look like that. readServerRoles() asks Discord
 * instead, because it can't do without.
 */
export function botUserIdIn(token: string | undefined): string | null {
  const id = Buffer.from(token?.split(".")[0] ?? "", "base64").toString("latin1");
  return /^\d{17,20}$/.test(id) ? id : null;
}
