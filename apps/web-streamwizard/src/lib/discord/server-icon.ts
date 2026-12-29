/** Where Discord has a server's icon. Null for a server without one. */
export const serverIconUrl = (guildId: string, iconHash: string | null): string | null =>
  iconHash && `https://cdn.discordapp.com/icons/${guildId}/${iconHash}.webp?size=96`;

/** The server's icon as a picture in a message. Also there without one, so nobody wonders where it went. */
export const serverIconChoice = (url: string | null) => ({
  key: "server" as const,
  label: "Your server's icon",
  url: url ?? undefined,
  missing: url ? undefined : "Your server doesn't have an icon yet. Add one in Discord, in your server settings.",
});
