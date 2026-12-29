import type { DiscordApiConfig } from "./guilds/client";
import { DiscordEventsClient } from "./guilds/events";
import { DiscordGuildsClient } from "./guilds/guilds";
import { DiscordInvitesClient } from "./guilds/invites";
import { DiscordMembersClient } from "./guilds/members";

export {
  DiscordApiError,
  DiscordErrorCode,
  DiscordForbiddenError,
  DiscordMemberNotFoundError,
  DiscordNotFoundError,
  DiscordRateLimitError,
  DiscordRefusedError,
  DiscordRoleNotFoundError,
  DiscordUnavailableError,
  DiscordUnknownChannelError,
  DiscordUnknownEventError,
  DiscordUnknownGuildError,
  DiscordUnknownMessageError,
  type DiscordErrorKind,
} from "./errors";
export type { DiscordApiConfig } from "./guilds/client";
export { createServerLeaver, type ServerLeaverOptions, type ServerToLeave } from "./guilds/leave-server";
export { DiscordEventStatus, type DiscordEventChanges, type DiscordEventInput, type DiscordScheduledEvent } from "./guilds/events";
export {
  DiscordChannelType,
  type DiscordApplicationCommand,
  type DiscordChannel,
  type DiscordCreateChannelInput,
  type DiscordCreateRoleInput,
  type DiscordForumTag,
  type DiscordGuild,
  type DiscordInvite,
  type DiscordMember,
  type DiscordMessage,
  type DiscordPermissionOverwrite,
  type DiscordRole,
  type DiscordUser,
} from "./guilds/types";
export {
  createDiscordInvite,
  getDiscordChannel,
  getDiscordChannelMemberPermissions,
  renameDiscordChannel,
  type DiscordCreateInviteInput,
} from "./channels/channels";
export {
  createDiscordForumPost,
  createDiscordThread,
  deleteDiscordThread,
  forumNeedsTag,
  type DiscordCreateThreadInput,
  type DiscordForumPost,
  type DiscordForumPostInput,
  type DiscordThread,
} from "./channels/threads";
export { canViewChannel } from "./roles/channel-view";
export { readServerRoles, type ServerRoles } from "./roles/server-roles";
export { deleteDiscordChannelMessage, editDiscordChannelMessage, endDiscordPoll, pinDiscordMessage, publishToFollowers, sendDiscordChannelMessage } from "./messages/channel";
export {
  DiscordButtonStyle,
  DiscordComponentType,
  DiscordMessageFlag,
  type DiscordActionButton,
  type DiscordActionRow,
  type DiscordButton,
  type DiscordButtonEmoji,
  type DiscordCollapsible,
  type DiscordCollapsibleItem,
  type DiscordContainer,
  type DiscordLinkButton,
  type DiscordMediaGallery,
  type DiscordMessageComponent,
  type DiscordSection,
  type DiscordSeparator,
  type DiscordTextDisplay,
  type DiscordThumbnail,
} from "./messages/components";
export { sendDiscordDirectMessage } from "./messages/dm";
export { whyPingNotAllowed, type PingCheck, type PingRefusal } from "./messages/ping-rules";
export type { DiscordAllowedMentions, DiscordEmbed, DiscordMessageBody, DiscordMessagePayload } from "./messages/payload";
export {
  executeDiscordWebhook,
  DiscordWebhookGoneError,
  DiscordWebhookRefusedError,
  DiscordWebhookRequestError,
  type DiscordWebhookMessage,
  answerDiscordCommand,
} from "./messages/webhook";
export { type DiscordConnection, getDiscordTokenConnections, getDiscordTokenOwner } from "./token-owner";

/** One server, seen by the bot. */
export class DiscordApi {
  public members: DiscordMembersClient;
  public guilds: DiscordGuildsClient;
  public events: DiscordEventsClient;
  public invites: DiscordInvitesClient;

  constructor(config: DiscordApiConfig) {
    this.members = new DiscordMembersClient(config);
    this.guilds = new DiscordGuildsClient(config);
    this.events = new DiscordEventsClient(config);
    this.invites = new DiscordInvitesClient(config);
  }
}
