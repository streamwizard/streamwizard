import { Ticket, TicketCheck } from "lucide-react";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countOpenTickets, getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { TicketsForm } from "@/components/discord/tickets/settings/tickets-form";
import { StatCard } from "@/components/shared/stat-card";
import { StatGrid } from "@/components/shared/stat-grid";
import { getGuildChannels, getGuildRoles, requireDiscordContext } from "@/lib/discord/api";
import { toChannelOptions, toRoleOptions } from "@repo/ui/components/discord/options";

export const dynamic = "force-dynamic";

export default async function DiscordTicketSettingsPage() {
  const { guildId } = requireDiscordContext();
  const [settings, openTickets, channels, roles] = await Promise.all([
    getTicketSettings(supabaseAdmin, guildId),
    countOpenTickets(supabaseAdmin, guildId),
    getGuildChannels(),
    getGuildRoles(),
  ]);

  const initial = {
    enabled: settings?.enabled ?? false,
    staffRoleId: settings?.staff_role_id ?? null,
    categoryId: settings?.category_id ?? null,
    panelChannelId: settings?.panel_channel_id ?? null,
    blockedRoleIds: settings?.blocked_role_ids ?? [],
    maxOpenPerUser: settings?.max_open_per_user ?? null,
    claimHidesFromOtherStaff: settings?.claim_hides_from_other_staff ?? false,
    closeOnMemberLeave: settings?.close_on_member_leave ?? false,
    dmOnClose: settings?.dm_on_close ?? true,
    dmOpenEnabled: settings?.dm_open_enabled ?? false,
  };

  return (
    <div className="space-y-6">
      <StatGrid cols={2}>
        <StatCard title="Open tickets" value={openTickets} icon={Ticket} />
        <StatCard title="Tickets opened all time" value={settings?.ticket_counter ?? 0} icon={TicketCheck} />
      </StatGrid>
      <TicketsForm
        key={JSON.stringify(settings)}
        initial={initial}
        textChannels={toChannelOptions(channels, ["text"])}
        categories={toChannelOptions(channels, ["category"])}
        roles={toRoleOptions(roles)}
        hasPanel={!!settings?.panel_message_id}
      />
    </div>
  );
}
