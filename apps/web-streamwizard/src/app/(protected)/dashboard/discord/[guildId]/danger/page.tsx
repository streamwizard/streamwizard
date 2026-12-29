import type { Metadata } from "next";
import { RemoveServer } from "@/components/discord/remove-server";
import { getOwnDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord danger zone" };

/** Works in every state of a server, so it doesn't send anybody away while the bot is leaving. */
export default async function DangerPage({ params }: { params: Promise<{ guildId: string }> }) {
  const { server } = await getOwnDiscordServer((await params).guildId);
  return <RemoveServer guildId={server.guild_id} name={server.name} botIsIn={!server.removed_at} />;
}
