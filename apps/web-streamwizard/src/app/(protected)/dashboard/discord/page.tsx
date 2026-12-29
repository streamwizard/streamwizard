import type { Metadata } from "next";
import { FaDiscord } from "react-icons/fa";
import { Card } from "@repo/ui/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordLimitsForUser } from "@repo/supabase/queries/discord/servers/limits";
import { listServersOfUser } from "@repo/supabase/queries/discord/servers/servers";
import { checkProductAccess, DISCORD_BOT_PRODUCT } from "@repo/supabase/queries/subscriptions/subscriptions";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { Notice } from "@/components/discord/notice";
import { ResultNotice } from "@/components/discord/result-notice";
import { ServerRow } from "@/components/discord/server-row";
import { getPageAuthContext } from "@/lib/auth";

export const metadata: Metadata = { title: "Discord bot" };

export default async function DiscordPage() {
  const { supabase, user } = await getPageAuthContext();
  const [invited, servers, limits] = await Promise.all([
    checkProductAccess(supabase, DISCORD_BOT_PRODUCT),
    listServersOfUser(supabaseAdmin, user.id),
    getDiscordLimitsForUser(supabaseAdmin, user.id),
  ]);
  const used = servers.filter(({ state }) => state !== "removed").length;
  const atLimit = used >= limits.max_servers;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Discord bot</h1>
          <p className="text-muted-foreground text-sm">Put the StreamWizard bot in your own Discord server, and pick what it does there.</p>
        </div>
        {invited && servers.length > 0 && (
          <AddBotButton disabled={atLimit} className="h-11 md:h-9">
            Add to server
          </AddBotButton>
        )}
      </div>

      <ResultNotice />

      {!invited && (
        <Notice>
          <p data-record="true">
            {servers.length > 0
              ? "Your invite for the Discord bot has ended, so nothing new starts in your servers. You can still remove the bot and delete what we saved."
              : "The Discord bot is invite only for now. This account has no invite, so there's nothing to set up here yet."}
          </p>
        </Notice>
      )}

      {servers.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-lg font-semibold">Your servers</h2>
            {invited && (
              <span className="text-muted-foreground text-sm tabular-nums">
                {used} of {limits.max_servers} used
              </span>
            )}
          </div>
          {invited && atLimit && <p className="text-muted-foreground text-sm">Remove the bot from a server to make room for another.</p>}
          <Card className="gap-0 overflow-hidden py-0">
            <ul className="divide-y">
              {servers.map(({ state, server }) => (
                <ServerRow key={server.guild_id} state={state} server={server} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      {invited && servers.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FaDiscord aria-hidden />
            </EmptyMedia>
            <EmptyTitle>The bot isn&apos;t in a server of yours yet</EmptyTitle>
            <EmptyDescription>You pick the server at Discord. The bot asks to be an administrator there, so everything works right away.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <AddBotButton className="h-11 md:h-9">Add to server</AddBotButton>
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}
