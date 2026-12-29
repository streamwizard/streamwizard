import { cutText } from "../lib/text";
import { type DiscordMember, type DiscordRef, MEMBER_ROLES_MAX } from "./discord-types";

const NAME_MAX = 100;

/** A server, channel or role as an event has it. */
export const named = ({ id, name }: DiscordRef): DiscordRef => ({ id, name: cutText(name, NAME_MAX) });

/** A member as an event has them, with the facts the bot knew. */
export const memberRef = ({ name, roles, ...facts }: DiscordMember): DiscordMember => ({
  ...facts,
  name: cutText(name, NAME_MAX),
  ...(roles && { roles: roles.slice(0, MEMBER_ROLES_MAX).map(named) }),
});
