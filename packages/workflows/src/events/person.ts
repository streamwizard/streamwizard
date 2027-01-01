import type { NeutralEvent } from "./types";

/**
 * The viewer behind an event (the raider, the gifter, the chatter), or null
 * when there is none or they're anonymous. Always a Twitch account: who did
 * something in Discord is the event's member (`eventMember`).
 */
export function eventPerson(event: NeutralEvent): { id: string; name: string } | null {
  switch (event.type) {
    case "stream.raid":
      return event.data.from;
    case "stream.gift_sub":
      return event.data.gifter;
    case "stream.cheer":
      return event.data.user;
    case "stream.follow":
    case "stream.subscribe":
    case "stream.redemption":
    case "stream.chat_message":
    case "stream.automod_hold":
    case "stream.unban_request":
    case "discord.account_linked":
    case "discord.member_birthday":
    case "command.used":
      return event.data.user;
    default:
      return null;
  }
}

/** The Discord member behind an event, or null for an event that isn't from Discord. */
export function eventMember(event: NeutralEvent): { id: string; name: string } | null {
  switch (event.type) {
    case "discord.command_used":
    case "discord.button_clicked":
    case "discord.member_joined":
    case "discord.member_left":
    case "discord.rules_agreed":
    case "discord.server_boosted":
    case "discord.role_gained":
    case "discord.role_lost":
    case "discord.account_linked":
    case "discord.member_birthday":
    case "command.used":
      return event.data.member;
    default:
      return null;
  }
}

/** Who did it, on the platform it happened on: for an event from Discord the member, else the viewer. For a cooldown per person and "the same person". */
export function eventActor(event: NeutralEvent): { id: string; name: string } | null {
  return eventMember(event) ?? eventPerson(event);
}

/** What they wrote with it: a chat message, or the text sent along with a redemption, a cheer, a resub or a slash command. "" for anything else. */
export function eventText(event: NeutralEvent): string {
  switch (event.type) {
    case "stream.chat_message":
    case "stream.automod_hold":
    case "stream.unban_request":
    case "discord.command_used":
    case "command.used":
      return event.data.text;
    case "stream.redemption":
      return event.data.input;
    case "stream.cheer":
    case "stream.subscribe":
      return event.data.message;
    default:
      return "";
  }
}

/** Where the answer to a command goes: Twitch chat, or that one use of a slash command. Null for an event that isn't a command. */
export function eventAnswerTo(event: NeutralEvent): { platform: "twitch" } | { platform: "discord"; eventId: string } | null {
  if (event.type !== "command.used") return null;
  return event.data.platform === "discord" ? { platform: "discord", eventId: event.id } : { platform: "twitch" };
}

/** The message in Twitch chat behind an event, typed as itself or as a command. What the streamer's own steps say in chat comes back as one. */
export function eventChatMessage(event: NeutralEvent): { id: string; chatterId: string } | null {
  if (event.type === "stream.chat_message") return { id: event.data.messageId, chatterId: event.data.user.id };
  if (event.type !== "command.used" || !event.data.messageId || !event.data.user) return null;
  return { id: event.data.messageId, chatterId: event.data.user.id };
}
