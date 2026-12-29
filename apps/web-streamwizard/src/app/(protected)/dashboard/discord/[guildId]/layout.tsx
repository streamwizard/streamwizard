import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { LiveServer } from "@/components/discord/live-server";
import { ResultNotice } from "@/components/discord/result-notice";
import { ServerIcon } from "@/components/shared/discord/server-icon";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { getOwnDiscordServer } from "@/server/discord/servers/page";

/** Around every page of one server. Each page checks the server for itself too, see requireDiscordServer. */
export default async function DiscordServerLayout({ children, params }: { children: ReactNode; params: Promise<{ guildId: string }> }) {
  const { server } = await getOwnDiscordServer((await params).guildId);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <div className="space-y-3">
        <Link href={DISCORD_HOME} className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm">
          <ArrowLeft aria-hidden className="size-4" />
          Your servers
        </Link>
        <h1 className="flex min-w-0 items-center gap-3 text-2xl font-semibold tracking-tight">
          <ServerIcon guildId={server.guild_id} name={server.name} iconHash={server.icon_hash} />
          <span className="min-w-0 truncate">{server.name}</span>
        </h1>
      </div>
      <LiveServer guildId={server.guild_id} />
      <ResultNotice />
      {children}
    </div>
  );
}
