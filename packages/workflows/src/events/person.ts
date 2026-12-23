import type { NeutralEvent } from "./types";

/** The viewer behind an event (the raider, the gifter, the chatter), or null when there is none or they're anonymous. */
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
      return event.data.user;
    default:
      return null;
  }
}

/** What they wrote with it: a chat message, or the text sent along with a redemption, a cheer or a resub. "" for anything else. */
export function eventText(event: NeutralEvent): string {
  switch (event.type) {
    case "stream.chat_message":
    case "stream.automod_hold":
    case "stream.unban_request":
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
