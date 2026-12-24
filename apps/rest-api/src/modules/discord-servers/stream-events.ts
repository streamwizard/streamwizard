import { env } from "@/env";
import { backgroundWork } from "@/lib/background-work";
import { announceLive } from "@/modules/discord-servers/alerts/announce";
import { endLive } from "@/modules/discord-servers/alerts/end";
import { updateLive } from "@/modules/discord-servers/alerts/update";
import { recapOnStreamEnd, recapOnStreamStart } from "@/modules/discord-servers/recap/stream-hooks";
import { liveRoleOnStreamEnd, liveRoleOnStreamStart } from "@/modules/discord-servers/roles/live-role";

// What a stream of somebody with a StreamWizard account does in the Discord
// servers of streamers. Called by the EventSub handlers. Each part is
// background work of its own: nothing waits for it, and one that fails is
// reported and touches neither the others nor StreamWizard's own flow.

export interface StreamStart {
  broadcasterId: string;
  /** The account whose channel it is. */
  userId: string;
  login: string;
  name: string;
  streamId: string;
  startedAt: Date;
  title: string | null;
  categoryId: string | null;
  category: string | null;
}

export interface StreamEnd {
  broadcasterId: string;
  userId: string;
  /** Null when the live row no longer named the stream. */
  streamId: string | null;
  endedAt: Date;
}

export type ChannelUpdate = Pick<StreamStart, "broadcasterId" | "login" | "name" | "title" | "categoryId" | "category">;

/** Every server's row and every post goes through the bot, so without its token there is nothing to do. */
const isOn = (): boolean => Boolean(env.DISCORD_BOT_TOKEN);

export function discordServersOnStreamStart(stream: StreamStart): void {
  if (!isOn()) return;
  const { userId, streamId } = stream;
  backgroundWork.run("discord-servers.stream-start.alerts", announceLive(stream), { userId, streamId });
  backgroundWork.run("discord-servers.stream-start.live-role", liveRoleOnStreamStart(stream), { userId, streamId });
  backgroundWork.run("discord-servers.stream-start.recap", recapOnStreamStart(stream), { userId, streamId });
}

export function discordServersOnStreamEnd(stream: StreamEnd): void {
  if (!isOn()) return;
  const { userId, streamId } = stream;
  backgroundWork.run("discord-servers.stream-end.alerts", endLive(stream), { userId, streamId });
  backgroundWork.run("discord-servers.stream-end.live-role", liveRoleOnStreamEnd(stream), { userId, streamId });
  backgroundWork.run("discord-servers.stream-end.recap", recapOnStreamEnd(stream), { userId, streamId });
}

/** A new title or category, also while the channel is offline. */
export function discordServersOnChannelUpdate(channel: ChannelUpdate): void {
  if (!isOn()) return;
  backgroundWork.run("discord-servers.channel-update.alerts", updateLive(channel));
}
