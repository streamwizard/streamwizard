import "server-only";

import { COMMANDS_CHANGED } from "@repo/commands/messages";
import { reportError } from "@repo/sentry";
import { pushToUser } from "@repo/ws-client";
import { env } from "@/lib/env";
import { refreshServersOf } from "@/server/discord/servers/refresh";

/**
 * Tells both bots that this account's commands changed. The change is saved
 * already and they look by themselves every minute, so it never fails on this.
 */
export async function notifyCommandsChanged(userId: string): Promise<void> {
  refreshServersOf(userId, "commands.refresh-discord");
  await pushToUser(COMMANDS_CHANGED, { wsServerUrl: env.WS_SERVER_URL })(userId, {}).catch((error) => reportError(error, "commands.notify-changed", { userId }));
}
