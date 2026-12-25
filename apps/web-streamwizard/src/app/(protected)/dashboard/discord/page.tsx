import type { Metadata } from "next";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getDiscordLimitsForUser } from "@repo/supabase/queries/discord/servers/limits";
import { listServersOfUser } from "@repo/supabase/queries/discord/servers/servers";
import { checkProductAccess, DISCORD_BOT_PRODUCT } from "@repo/supabase/queries/subscriptions/subscriptions";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { Notice } from "@/components/discord/notice";
import { ResultNotice } from "@/components/discord/result-notice";
import { ServerCard } from "@/components/discord/server-card";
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
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Discord bot</h1>
        <p className="text-muted-foreground text-sm">
          Put the StreamWizard bot in your own Discord server, and pick per server what it does there.
        </p>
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

      {(invited || servers.length > 0) && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="font-medium">Your servers</h2>
            {invited && (
              <span className="text-muted-foreground text-sm">
                {used} of {limits.max_servers}
              </span>
            )}
          </div>
          {servers.map(({ state, server }) => (
            <ServerCard key={server.guild_id} state={state} server={server} />
          ))}
          {servers.length === 0 && (
            <p className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
              The bot isn&apos;t in a server of yours yet. At Discord you pick the server, and you need Manage Server there.
            </p>
          )}
          {invited && (
            <div className="flex flex-col items-start gap-2 pt-1">
              <AddBotButton disabled={atLimit} className="h-11 md:h-9">
                Add to server
              </AddBotButton>
              {atLimit && (
                <p className="text-muted-foreground text-sm">
                  You&apos;re using all {limits.max_servers} of your servers. Remove the bot from one to make room for another.
                </p>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
