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

/** An account on another service that somebody connected to their Discord account. */
export interface DiscordConnection {
  /** The service, for example "twitch". */
  type: string;
  /** Their id there: for Twitch the user id. */
  id: string;
  name: string;
  /** Only true when Discord says so. Somebody can add a connection that isn't. */
  verified: boolean;
  revoked: boolean;
}

/**
 * What the user who gave this OAuth access token has connected (scope
 * `connections`). Throws when Discord doesn't take the token or doesn't answer
 * with a list we can read, so an empty list means that nothing is connected.
 */
export async function getDiscordTokenConnections(accessToken: string): Promise<DiscordConnection[]> {
  const response = await fetch("https://discord.com/api/v10/users/@me/connections", {
    headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Discord token connections lookup failed: ${response.status}`);
  const connections: unknown = await response.json();
  if (!Array.isArray(connections)) throw new Error("Discord token connections lookup gave no list");
  return connections.map((connection: Partial<Record<keyof DiscordConnection, unknown>> | null) => {
    const { type, id, name, verified, revoked } = connection ?? {};
    if (typeof type !== "string" || typeof id !== "string" || !id || typeof name !== "string") {
      throw new Error("Discord token connections lookup gave a connection without an account");
    }
    return { type, id, name, verified: verified === true, revoked: revoked === true };
  });
}
