import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Hand } from "lucide-react";
import { Card } from "@repo/ui";
import { MessageRow } from "@/components/discord/messages/message-row";
import { StartingPoints } from "@/components/discord/messages/starting-points";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { discordServerPath } from "@/lib/discord/tabs";
import { loadMessageList } from "@/server/discord/messages/load";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord messages" };

export default async function MessagesPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const { messages, usage } = await loadMessageList(access);
  const atLimit = isFull(usage);

  return (
    // Not awaited: only the channel names wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(access.server)}>
      <div className="space-y-8">
        <section className="space-y-3">
          <UsageHeading usage={usage} full="You're using all the messages of your plan. Delete one to make another.">
            Your messages
          </UsageHeading>
          {messages.length > 0 ? (
            <Card className="gap-0 py-0">
              <ul className="divide-y">
                {messages.map((message) => (
                  <MessageRow key={message.id} guildId={guildId} message={message} atLimit={atLimit} />
                ))}
              </ul>
            </Card>
          ) : (
            <p className="text-muted-foreground text-sm" data-record="true">
              No messages yet. Pick something below to start with, change it to your own words, and the bot posts it in the channel you pick.
            </p>
          )}
        </section>

        {!atLimit && (
          <section className="space-y-3">
            <h2 className="font-medium" data-record="true">
              Make a new one
            </h2>
            <StartingPoints guildId={guildId} />
          </section>
        )}

        <Card className="p-0">
          <Link
            href={discordServerPath(guildId, "messages/welcome")}
            className="hover:bg-muted/50 focus-visible:ring-ring/50 flex items-center gap-3 rounded-xl p-4 transition-colors outline-none focus-visible:ring-[3px]"
            data-record="true"
          >
            <Hand aria-hidden className="text-muted-foreground h-5 w-5 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Welcome message</span>
              <span className="text-muted-foreground block text-sm">What the bot posts when somebody joins, and the role they get. It has a page of its own.</span>
            </span>
            <ChevronRight aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
          </Link>
        </Card>
      </div>
    </ServerOptionsProvider>
  );
}
