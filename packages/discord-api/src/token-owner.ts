import { USER_AGENT } from "./lib/user-agent";

/**
 * The Discord user who gave this OAuth access token, as Discord answers it. The
 * address comes along when the token may read it. Throws when Discord doesn't
 * take the token or doesn't answer.
 */
export async function getDiscordTokenOwner(accessToken: string): Promise<{ id: string; email: string | null }> {
  const response = await fetch("https://discord.com/api/v10/users/@me", {
    headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Discord token owner lookup failed: ${response.status}`);
  const { id, email } = (await response.json()) as { id?: unknown; email?: unknown };
  if (typeof id !== "string" || !id) throw new Error("Discord token owner lookup gave no id");
  return { id, email: typeof email === "string" && email ? email : null };
}
