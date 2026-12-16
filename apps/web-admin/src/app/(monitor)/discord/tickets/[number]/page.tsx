import { notFound } from "next/navigation";
import { getDiscordUserIdForUser, getLinkedStreamWizardAccount } from "@repo/supabase/queries/discord/discord";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { formatTicketNumber, getTicketByNumber } from "@repo/supabase/queries/tickets/tickets";
import {
  isActiveCategory,
  listTicketAnswers,
  listTicketCategories,
  listTicketProducts,
} from "@repo/supabase/queries/tickets/config";
import { listTicketTags } from "@repo/supabase/queries/tickets/tags";
import { TicketPage } from "@/components/discord/tickets/detail/ticket-page";
import { assertAdmin } from "@/lib/auth/assert-admin";
import { env } from "@/lib/env";
import { requireDiscordContext } from "@/lib/discord/api";
import { buildTicketSnapshot } from "@/lib/discord/tickets/ticket-snapshot";
import { PageCrumb } from "@/lib/nav/crumbs";

export const dynamic = "force-dynamic";

// Reads once, then hands off: the client page follows the ticket's rows over
// Supabase Realtime, so nothing here runs again while it's open.
export default async function DiscordTicketPage({ params }: { params: Promise<{ number: string }> }) {
  // Admin first: looking the ticket up before this told anyone who reached
  // the page whether a ticket number exists.
  const adminUserId = await assertAdmin();

  // Digits only. parseInt would read "12.css" as ticket 12.
  const { number } = await params;
  if (!/^\d+$/.test(number)) notFound();
  const ticketNumber = Number(number);

  const { guildId } = requireDiscordContext();
  const ticket = await getTicketByNumber(supabaseAdmin, guildId, ticketNumber);
  if (!ticket) notFound();
  const [snapshot, linkedAccount, adminDiscordId, categories, products, answers, tags] = await Promise.all([
    buildTicketSnapshot(ticket),
    getLinkedStreamWizardAccount(supabaseAdmin, ticket.opener_discord_user_id, ticket.opener_user_id),
    getDiscordUserIdForUser(supabaseAdmin, adminUserId),
    listTicketCategories(supabaseAdmin, guildId),
    listTicketProducts(supabaseAdmin, guildId),
    listTicketAnswers(supabaseAdmin, ticket.id),
    ticket.status === "open" ? listTicketTags(supabaseAdmin, guildId) : Promise.resolve([]),
  ]);

  return (
    <>
      <PageCrumb label={formatTicketNumber(ticket.ticket_number)} href={`/discord/tickets/${ticket.ticket_number}`} />
      <TicketPage
        snapshot={snapshot}
        config={{
          guildId,
          categories: categories.map((c) => ({
            slug: c.slug,
            name: c.name,
            active: isActiveCategory(c),
            claimingEnabled: c.claiming_enabled !== false,
          })),
          products: products.map((p) => ({ slug: p.slug, label: p.label })),
          answers: answers.map((a) => ({ id: a.id, label: a.label, value: a.value })),
          tags: tags.map((tag) => ({ name: tag.name, content: tag.content })),
          linkedAccount,
          // Server events are keyed on the account id, so it is the person's distinct id in PostHog.
          posthogPersonUrl:
            linkedAccount && env.POSTHOG_PROJECT_URL
              ? `${env.POSTHOG_PROJECT_URL.replace(/\/$/, "")}/person/${encodeURIComponent(linkedAccount.userId)}`
              : null,
          linked: !!adminDiscordId,
        }}
      />
    </>
  );
}
