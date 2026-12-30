import "server-only";

import { ActionError } from "@/lib/action-error";
import { ROLE_FROM_TWITCH } from "@/lib/discord/welcome/join-role";
import { listTwitchRoleIds } from "@/server/discord/messages/twitch-roles";
import { checkRoleToGive } from "@/server/discord/servers/checked-ids";
import type { ActiveServer } from "@/server/discord/servers/page";

/** Whether the bot can give this role to anybody who comes in, however they do. Throws the sentence for the streamer when it can't. */
export async function checkNewcomerRole({ server, settings }: ActiveServer, roleId: string): Promise<void> {
  await checkRoleToGive(server, roleId);
  if ((await listTwitchRoleIds(settings)).includes(roleId)) throw new ActionError(ROLE_FROM_TWITCH);
}
