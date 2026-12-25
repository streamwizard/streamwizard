import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordServer, listServersOfUser } from "@repo/supabase/queries/discord/servers/servers";
import { ResultNotice } from "@/components/discord/result-notice";
import { type PickableServer, ServerPicker } from "@/components/discord/server-picker";
import { ServerTabs } from "@/components/discord/server-tabs";
import { DISCORD_HOME } from "@/lib/discord/tabs";
import { getOwnDiscordServer } from "@/server/discord/servers/page";

const pickable = (server: DiscordServer): PickableServer => ({
  guildId: server.guild_id,
  name: server.name,
  iconHash: server.icon_hash,
});

/** Around every page of one server. Each page checks the server for itself too, see requireDiscordServer. */
export default async function DiscordServerLayout({ children, params }: { children: ReactNode; params: Promise<{ guildId: string }> }) {
  const { status, server } = await getOwnDiscordServer((await params).guildId);
  const servers = await listServersOfUser(supabaseAdmin, server.user_id);

  return (
    <div className="w-full max-w-3xl space-y-6">
      <div className="space-y-3">
        <Link href={DISCORD_HOME} className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm">
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Your servers
        </Link>
        <ServerPicker current={pickable(server)} servers={servers.map((listed) => pickable(listed.server))} />
      </div>
      {status === "active" && <ServerTabs guildId={server.guild_id} />}
      <ResultNotice />
      {children}
    </div>
  );
}
