import type { ChannelKind } from "@repo/ui/components/discord/channel-kind";
import type { PickerOption } from "@repo/ui/components/discord/options";

/** A channel or category of the server, in the order of Discord's sidebar. */
export interface ChannelOption extends PickerOption {
  kind: ChannelKind;
}

/** A role of the server, the highest first. Without @everyone. */
export interface RoleOption extends Pick<PickerOption, "value" | "label" | "color"> {
  /** Why the bot may not give it, as a sentence. Null when it may. */
  notGiven: string | null;
  /** The same for the one role that only the channel's Twitch moderators get: that one may moderate. */
  notGivenToMods: string | null;
  /** Everybody in the server may mention it, so the bot may too. */
  mentionable: boolean;
}

/** What Discord has in a server, for the pickers of a page. */
export type ServerOptions =
  | { status: "ready"; channels: ChannelOption[]; roles: RoleOption[] }
  /** Nobody knows what is there now, so nothing may be called deleted. `text` says why. */
  | { status: "unread"; text: string };

export const DISCORD_NOT_ANSWERING = "Discord didn't answer, so we can't show what's in your server right now. Reload the page in a minute.";

/** Where a post can go. */
export const POST_CHANNELS: readonly ChannelKind[] = ["text", "announcement"];
