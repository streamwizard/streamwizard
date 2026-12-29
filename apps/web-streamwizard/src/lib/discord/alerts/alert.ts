import type { AlertPing } from "@repo/discord-message/alerts";
import type { AlertOnEnd, DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";

/** A channel on Twitch, as its alert shows it. */
export interface AlertChannel {
  broadcasterId: string;
  login: string;
  name: string;
  avatarUrl: string | null;
}

/** What a streamer sets for one alert. */
export interface AlertDraft {
  channelId: string | null;
  text: string;
  ping: AlertPing;
  onEnd: AlertOnEnd;
  /** Publishes it, when the channel is an announcement channel. */
  sendToFollowers: boolean;
}

/** An alert that is saved. */
export interface SavedAlert {
  id: string;
  channel: AlertChannel;
  enabled: boolean;
  draft: AlertDraft;
  /** What stands in its way, as sentences. */
  problems: string[];
}

export const NEW_ALERT: AlertDraft = { channelId: null, text: "", ping: null, onEnd: "update", sendToFollowers: false };

const ON_END: readonly AlertOnEnd[] = ["update", "delete", "keep"];

export const toSavedAlert = (target: DiscordAlertTarget, problems: string[]): SavedAlert => ({
  id: target.id,
  channel: { broadcasterId: target.broadcaster_id, login: target.broadcaster_login, name: target.broadcaster_name, avatarUrl: target.avatar_url },
  enabled: target.enabled,
  draft: {
    channelId: target.channel_id,
    text: target.text,
    ping: target.ping,
    onEnd: ON_END.find((choice) => choice === target.on_end) ?? NEW_ALERT.onEnd,
    sendToFollowers: target.send_to_followers,
  },
  problems,
});

const ALERTS_ARE_OFF = "Go-live alerts as a whole are off, so nothing goes out yet. Switch them on at the top of this page.";

/** After a new alert is saved. `alertsOn`: the switch for all of them, as it is after the save. */
export const newAlertSaved = (name: string, alertsOn: boolean): string =>
  `Saved. ${alertsOn ? `The bot posts the next time ${name} goes live.` : ALERTS_ARE_OFF}`;

/** After one alert is switched on or off. */
export function switchedText(name: string, { enabled, alertsOn }: { enabled: boolean; alertsOn: boolean }): string {
  if (!enabled) return `The alert for ${name} is off.`;
  return `The alert for ${name} is on. ${alertsOn ? "It starts with the next stream." : ALERTS_ARE_OFF}`;
}

/** Whether anything under "More options" was changed, so it opens by itself. */
export const hasMoreOptions = ({ text, ping, onEnd }: AlertDraft): boolean => text !== "" || ping !== null || onEnd !== NEW_ALERT.onEnd;
