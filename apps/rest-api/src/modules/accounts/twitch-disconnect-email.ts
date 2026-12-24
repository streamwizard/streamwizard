import type { TransactionalEmail } from "@repo/posthog/messaging";
import { deletionNotice } from "@/modules/accounts/deletion-notice";

/** The email after a Twitch disconnect, 7 days before the account is deleted (twitch-disconnects.ts). */
export function twitchDisconnectEmail(input: {
  userId: string;
  to: string;
  disconnectedAt: string;
  deletionDueAt: Date;
  webAppUrl: string;
}): TransactionalEmail {
  const { disconnectedAt, ...account } = input;
  return deletionNotice({
    ...account,
    templateKey: "twitch-disconnect",
    why: "StreamWizard isn't connected to your Twitch account any more, so we can't do anything for your channel.",
    keepIt: "Want to keep it? Sign in with Twitch before then and nothing gets deleted:",
    // One email per disconnect, however often the job retries.
    occasion: disconnectedAt,
  });
}
