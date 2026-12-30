import "server-only";

import { findTextBlock } from "@repo/discord-message/welcome";
import type { SavedInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { LinkSetup } from "@/lib/discord/invites/extras";
import { savedWelcome, welcomeVariables } from "@/lib/discord/welcome/message";

type WelcomeSettings = Pick<DiscordServerSettings, "welcome_enabled" | "welcome_channel_id" | "welcome_message">;

export function linkSetup(
  extras: readonly Pick<SavedInviteExtras, "isGone">[],
  { settings, serverName, allowed }: { settings: WelcomeSettings; serverName: string; allowed: number },
): LinkSetup {
  const block = findTextBlock(savedWelcome(settings.welcome_message));
  const isOff = !settings.welcome_enabled || settings.welcome_channel_id === null;
  return {
    usage: { used: extras.filter(({ isGone }) => !isGone).length, allowed },
    variables: welcomeVariables(serverName),
    normalText: block?.description ?? "",
    textNote: isOff
      ? "Your join message is off, so nobody sees this text now."
      : block
        ? null
        : "Your join message has no text block, so there is no place for this text. Add one to the message first.",
  };
}
