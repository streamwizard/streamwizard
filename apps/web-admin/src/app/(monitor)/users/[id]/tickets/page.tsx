import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listUserTickets } from "@repo/supabase/queries/users/admin-users";
import { listTicketCategories, listTicketProducts } from "@repo/supabase/queries/tickets/config";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@repo/ui/components/ui/empty";
import { TicketList } from "@/components/discord/tickets/ticket-list";
import { getDiscordContext } from "@/lib/discord/api";
import { resolveDiscordProfiles } from "@/lib/discord/users";
import { loadAdminUser } from "@/lib/users/users";

export const dynamic = "force-dynamic";

export default async function UserTicketsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await loadAdminUser(id);
  const guildId = getDiscordContext()?.guildId;
  if (!guildId) return <NoTickets title="Discord isn't set up here" text="Add the bot token and the server id to this app to see their tickets." />;

  // Which tickets are theirs (newest 100) comes from the shared query. It reads
  // a short column list, so the full rows the list needs for its state badges
  // are read by id here.
  const found = await listUserTickets(supabaseAdmin, { userId: user.id, discordUserId: user.discord?.userId ?? null, guildId });
  const [rows, categories, products] = await Promise.all([
    supabaseAdmin
      .from("discord_tickets")
      .select("*")
      // Our own server's tickets. Streamers have theirs in the same table.
      .eq("guild_id", guildId)
      .in(
        "id",
        found.map((ticket) => ticket.id),
      )
      .order("created_at", { ascending: false }),
    listTicketCategories(supabaseAdmin, guildId),
    listTicketProducts(supabaseAdmin, guildId),
  ]);
  if (rows.error) throw rows.error;
  const tickets = rows.data;

  if (!tickets.length) {
    return (
      <NoTickets
        title="No tickets"
        text={
          user.discord
            ? "Nothing opened from this account or its Discord."
            : "Nothing opened from this account. Tickets opened in Discord before linking only show once Discord is linked."
        }
      />
    );
  }

  const profiles = await resolveDiscordProfiles(
    tickets.flatMap((t) => [
      t.claimed_by_name ? null : t.claimed_by_discord_user_id,
      t.closed_by_name ? null : t.closed_by_discord_user_id,
    ]),
  );

  return (
    <TicketList
      tickets={tickets}
      categoryNames={new Map(categories.map((c) => [c.slug, c.name]))}
      productLabels={new Map(products.map((p) => [p.slug, p.label]))}
      profiles={Object.fromEntries(profiles)}
      hideOpener
    />
  );
}

function NoTickets({ title, text }: { title: string; text: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
