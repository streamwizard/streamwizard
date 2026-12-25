import { notFound } from "next/navigation";
import { createAnnouncement, parseAnnouncement } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getAnnouncement } from "@repo/supabase/queries/discord/announcements";
import { AnnouncementEditor } from "@/components/discord/announcements/announcement-editor";
import { ANNOUNCEMENT_CHANNEL_KINDS } from "@/lib/discord/messages/announcements";
import { getBotProfile, getGuildChannels, getGuildRoles, requireDiscordContext } from "@/lib/discord/api";
import { bannerUploadsEnabled } from "@/lib/discord/messages/banner-storage";
import { env } from "@/lib/env";
import { toChannelOptions, toRoleOptions } from "@repo/ui/components/discord/options";
import { PageCrumb } from "@/lib/nav/crumbs";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


export default async function DiscordAnnouncementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();

  const { guildId } = requireDiscordContext();
  const [row, channels, roles, bot] = await Promise.all([
    getAnnouncement(supabaseAdmin, guildId, id),
    getGuildChannels(),
    getGuildRoles(),
    getBotProfile(),
  ]);
  if (!row) notFound();

  return (
    <>
      <PageCrumb label="Announcement" href={`/discord/announcements/${row.id}`} />
      <AnnouncementEditor
        // A different announcement is a different editor: no draft or autosave state carries over.
        // The status is in the key too, so the form's baseline resets when the bot moves it along.
        key={`${row.id}:${row.status}:${row.posted_at ?? ""}`}
        id={row.id}
        initial={{
          // A stored draft from an older shape falls back to a blank one rather than a broken page.
          announcement: parseAnnouncement(row.draft) ?? createAnnouncement(),
          channelId: row.channel_id,
        }}
        state={{
          status: row.status,
          posted: parseAnnouncement(row.posted),
          postedChannelId: row.message_id ? row.channel_id : null,
          scheduledFor: row.scheduled_for,
          postedAt: row.posted_at,
          lastError: row.last_error,
        }}
        channels={toChannelOptions(channels, ANNOUNCEMENT_CHANNEL_KINDS)}
        roles={toRoleOptions(roles)}
        bot={bot}
        uploadsEnabled={bannerUploadsEnabled()}
        previewImageHosts={[
          env.NEXT_PUBLIC_CDN_URL,
          "https://cdn.discordapp.com",
          "https://media.discordapp.net",
        ].filter((h): h is string => !!h)}
      />
    </>
  );
}
