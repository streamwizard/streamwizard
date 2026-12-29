/**
 * What a failed call means for whoever made it:
 * - gone: Discord says the thing doesn't exist (any more).
 * - not_allowed: the bot may not do this here. Asking again won't change that,
 *   and too many of these answers get our address blocked: stop for a while.
 * - slow_down: a rate limit, see `retryAfterSeconds`.
 * - refused: Discord doesn't take this request as it is; the code says why.
 * - unavailable: no usable answer (network, timeout, Discord having trouble, our
 *   own token). Never read it as a "no", and a change may have gone through.
 */
export type DiscordErrorKind = "gone" | "not_allowed" | "slow_down" | "refused" | "unavailable";

/** Every error of a call with the bot's token. */
export abstract class DiscordApiError extends Error {
  abstract readonly kind: DiscordErrorKind;
}

/** Discord's own codes that callers look at. A refusal can carry any other one too. */
export const DiscordErrorCode = {
  UnknownChannel: 10003,
  UnknownGuild: 10004,
  UnknownMember: 10007,
  UnknownMessage: 10008,
  UnknownRole: 10011,
  UnknownUser: 10013,
  UnknownBan: 10026,
  UnknownScheduledEvent: 10070,
  /** The channel has as many pinned messages as Discord allows. */
  MaxPins: 30003,
  MaxGuildChannels: 30013,
  MaxInvites: 30016,
  /** 200 new commands a day in one server. */
  MaxDailyCommandCreates: 30034,
  /** 100 events that aren't over yet in one server. */
  MaxScheduledEvents: 30038,
  AlreadyPublished: 40033,
  ForumPostNeedsTag: 40067,
  CloudflareBlock: 40333,
  MissingAccess: 50001,
  /** The person doesn't take direct messages from the bot. */
  CannotMessageUser: 50007,
  MissingPermissions: 50013,
  /** Such as publishing in a channel that isn't an announcement channel. */
  WrongChannelType: 50024,
  /** A message in a thread that Discord closed can't be edited. */
  ThreadIsArchived: 50083,
  ThreadAlreadyExists: 160004,
  EventIsOver: 180000,
  PollExpired: 520001,
  NoPollsInChannel: 520002,
} as const;

/** Something that Discord doesn't know (any more). The classes below say what it was. */
export class DiscordNotFoundError extends DiscordApiError {
  readonly kind = "gone";
  constructor(
    message: string,
    /** Discord's own code, which says what it doesn't know. */
    readonly code: number,
  ) {
    super(message);
    this.name = "DiscordNotFoundError";
  }
}

/** Discord error code 10004: the server is gone, or the bot isn't in it. */
export class DiscordUnknownGuildError extends DiscordNotFoundError {
  constructor(guildId: string) {
    super(`Discord server ${guildId} no longer exists, or the bot isn't in it`, DiscordErrorCode.UnknownGuild);
    this.name = "DiscordUnknownGuildError";
  }
}

/** Discord error code 10003: the channel was deleted. A channel that is only hidden from the bot is a DiscordForbiddenError. */
export class DiscordUnknownChannelError extends DiscordNotFoundError {
  constructor(channelId: string) {
    super(`Discord channel ${channelId} no longer exists`, DiscordErrorCode.UnknownChannel);
    this.name = "DiscordUnknownChannelError";
  }
}

/** Discord error code 10008: the message is gone (deleted, or never there). */
export class DiscordUnknownMessageError extends DiscordNotFoundError {
  constructor(channelId: string, messageId: string) {
    super(`Discord message ${messageId} in channel ${channelId} no longer exists`, DiscordErrorCode.UnknownMessage);
    this.name = "DiscordUnknownMessageError";
  }
}

/** Discord error code 10070: the scheduled event is gone. */
export class DiscordUnknownEventError extends DiscordNotFoundError {
  constructor(eventId: string) {
    super(`Discord scheduled event ${eventId} no longer exists`, DiscordErrorCode.UnknownScheduledEvent);
    this.name = "DiscordUnknownEventError";
  }
}

// Thrown when Discord rejects a role grant/revoke because the user isn't a
// member of the guild (e.g. they OAuth'd on the website before joining the
// server). This is an expected, user-facing case — not a real failure — so
// callers should handle it distinctly from other errors.
export class DiscordMemberNotFoundError extends DiscordNotFoundError {
  constructor(discordUserId: string) {
    super(`Discord user ${discordUserId} is not a member of the guild`, DiscordErrorCode.UnknownMember);
    this.name = "DiscordMemberNotFoundError";
  }
}

// Thrown when the role itself is gone (deleted in Discord after it was
// configured). Also expected: the caller usually treats "nothing to remove"
// as done and lets the dashboard show the stale pick.
export class DiscordRoleNotFoundError extends DiscordNotFoundError {
  constructor(roleId: string) {
    super(`Discord role ${roleId} no longer exists in the guild`, DiscordErrorCode.UnknownRole);
    this.name = "DiscordRoleNotFoundError";
  }
}

/** The bot may not do this: a permission is missing, it can't see the channel, or its role is too low. */
export class DiscordForbiddenError extends DiscordApiError {
  readonly kind = "not_allowed";
  constructor(
    message: string,
    /** Discord's own code, mostly MissingAccess or MissingPermissions. */
    readonly code: number,
  ) {
    super(message);
    this.name = "DiscordForbiddenError";
  }
}

export class DiscordRateLimitError extends DiscordApiError {
  readonly kind = "slow_down";
  constructor(public retryAfterSeconds: number) {
    super(`Discord rate limited, retry after ${retryAfterSeconds}s`);
    this.name = "DiscordRateLimitError";
  }
}

/** Discord won't take the request as it is: a field it doesn't like, or a limit of the server that is reached. */
export class DiscordRefusedError extends DiscordApiError {
  readonly kind = "refused";
  constructor(
    message: string,
    readonly status: number,
    /** Discord's own code, 0 when it has none for this. */
    readonly code: number,
  ) {
    super(message);
    this.name = "DiscordRefusedError";
  }
}

/** No usable answer from Discord. What was asked may be fine, and a change may have gone through. */
export class DiscordUnavailableError extends DiscordApiError {
  readonly kind = "unavailable";
  constructor(
    message: string,
    /** Null when nothing answered at all. */
    readonly status: number | null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DiscordUnavailableError";
  }
}
