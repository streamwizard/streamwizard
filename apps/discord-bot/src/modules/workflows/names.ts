import type { APIGuildMember } from "discord.js";

/** The name people see in the server. */
export const nameOf = ({ nick, user }: Pick<APIGuildMember, "nick" | "user">): string => nick ?? user.global_name ?? user.username;
