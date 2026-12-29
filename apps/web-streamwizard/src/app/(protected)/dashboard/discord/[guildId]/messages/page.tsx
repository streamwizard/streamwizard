import type { Metadata } from "next";
import Link from "next/link";
import { Card } from "@repo/ui";
import { MessageRow } from "@/components/discord/messages/message-row";
import { StartingPoints } from "@/components/discord/messages/starting-points";
import { DoMore } from "@/components/discord/parts/do-more";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { discordServerPath, RULES_PAGE } from "@/lib/discord/pages";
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
          {access.settings.rules_message_id && (
            <p className="text-muted-foreground text-sm" data-record="true">
              Your rules count too. You find them under{" "}
              <Link href={discordServerPath(guildId, RULES_PAGE)} className="text-foreground underline">
                Rules
              </Link>
              .
            </p>
          )}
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
            <h2 className="text-lg font-semibold" data-record="true">
              Make a new one
            </h2>
            <StartingPoints guildId={guildId} />
          </section>
        )}
        <DoMore guildId={guildId} page="messages" />
      </div>
    </ServerOptionsProvider>
  );
}
