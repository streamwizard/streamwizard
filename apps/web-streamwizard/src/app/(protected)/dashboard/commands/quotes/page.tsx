import type { Metadata } from "next";
import { listQuotes } from "@repo/supabase/queries/quotes/quotes";
import { Quotes } from "@/components/quotes/quotes";
import { RefreshOnReturn } from "@/components/shared/refresh-on-return";
import { getPageAuthContext } from "@/lib/auth";
import { TAB_COMMANDS } from "@/lib/commands/ready-made";
import { loadReadyMade } from "@/server/commands/load";

export const metadata: Metadata = { title: "Quotes" };

export default async function QuotesPage() {
  const ctx = await getPageAuthContext();
  const [quotes, commands] = await Promise.all([listQuotes(ctx.supabase, ctx.user.id), loadReadyMade(ctx, TAB_COMMANDS.Quotes)]);
  return (
    <>
      <RefreshOnReturn />
      <Quotes quotes={quotes} commands={commands} />
    </>
  );
}
