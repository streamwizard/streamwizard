import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@repo/ui/components/ui/badge";
import { Card } from "@repo/ui/components/ui/card";
import type { ListedDiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { discordServerPath } from "@/lib/discord/tabs";
import { ServerIcon } from "./server-icon";

const STATES = {
  active: { label: "Bot is in", variant: "secondary" },
  ended: { label: "Paused", variant: "outline" },
  removed: { label: "Bot removed", variant: "outline" },
} as const;

const HINTS = { active: null, ended: "Nothing new starts here. Open it to see why.", removed: "Add the bot again, or delete what we saved." };

export function ServerCard({ state, server }: ListedDiscordServer) {
  const { label, variant } = STATES[state];
  return (
    <Card className="hover:bg-accent/50 relative flex-row items-center gap-4 p-4 transition-colors">
      <ServerIcon guildId={server.guild_id} name={server.name} iconHash={server.icon_hash} />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="w-full min-w-0 sm:flex-1">
          {/* The link covers the whole card. */}
          <Link
            href={discordServerPath(server.guild_id)}
            className="focus-visible:after:ring-ring/50 block truncate font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-[3px]"
          >
            {server.name}
          </Link>
          {HINTS[state] && (
            <p className="text-muted-foreground text-sm" data-record="true">
              {HINTS[state]}
            </p>
          )}
        </div>
        <Badge variant={variant} data-record="true">
          {label}
        </Badge>
      </div>
      <ChevronRight aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
    </Card>
  );
}
