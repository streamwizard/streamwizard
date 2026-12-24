import type { PostedClip } from "@repo/supabase/queries/discord/servers/clips";
import { Card } from "@repo/ui/components/ui/card";
import { LocalTime } from "./local-time";

/** The clips the bot posted in this server, newest first. */
export function PostedClips({ guildId, posted }: { guildId: string; posted: readonly PostedClip[] }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Posted lately</h3>
      {posted.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-record="true">
          Nothing yet. The clips the bot posts show up here.
        </p>
      ) : (
        <Card className="gap-0 divide-y py-0">
          {posted.map(({ rule_id: ruleId, twitch_clip_id: clipId, channel_id: channelId, message_id: messageId, created_at: at, clip }) => (
            <div key={`${ruleId}-${clipId}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate font-medium">{clip?.title ?? "A clip that isn't in your clips any more"}</p>
                <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                  {clip?.creator_name && `Clipped by ${clip.creator_name}, posted `}
                  {!clip?.creator_name && "Posted "}
                  <LocalTime at={at} />
                </p>
              </div>
              {messageId && (
                <a
                  href={`https://discord.com/channels/${guildId}/${channelId}/${messageId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center underline md:min-h-0"
                >
                  Open in Discord
                  <span className="sr-only">, {clip?.title ?? "clip"}, in a new tab</span>
                </a>
              )}
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}
