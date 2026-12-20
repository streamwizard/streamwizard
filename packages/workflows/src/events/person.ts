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

/** What they wrote with it: the chat message, or a redemption's text. "" for anything else. */
export function eventText(event: NeutralEvent): string {
  if (event.type === "stream.chat_message") return event.data.text;
  if (event.type === "stream.redemption") return event.data.input;
  if (event.type === "stream.automod_hold" || event.type === "stream.unban_request") return event.data.text;
  return "";
}
