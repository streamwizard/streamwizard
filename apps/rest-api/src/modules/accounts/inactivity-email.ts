import type { MessagingConfig, TransactionalEmail } from "@repo/posthog/messaging";
import { deletionNotice, formatNoticeDate, noticeMessaging } from "@/modules/accounts/deletion-notice";
import type { Env } from "@/schemas/env";

// The warning an inactive account gets 30 days before it is deleted
// (jobs/inactive-accounts.ts).

/**
 * How the inactive-accounts job sends its warnings, or null when the job must
 * stay off: it is not switched on, or there is no way to send email.
 */
export function inactivityMessaging(
  env: Pick<Env, "INACTIVE_ACCOUNT_DELETION_ENABLED"> & Parameters<typeof noticeMessaging>[0],
): MessagingConfig | null {
  return env.INACTIVE_ACCOUNT_DELETION_ENABLED === "true" ? noticeMessaging(env) : null;
}

export function inactivityWarningEmail(input: {
  userId: string;
  to: string;
  lastActiveAt: Date;
  deletionDueAt: Date;
  webAppUrl: string;
}): TransactionalEmail {
  const { lastActiveAt, ...account } = input;
  return deletionNotice({
    ...account,
    templateKey: "inactivity-warning",
    why: `You haven't used StreamWizard since ${formatNoticeDate(lastActiveAt)}: no sign-in and no stream with it. We delete accounts after 24 months without activity, because we don't keep data nobody uses.`,
    keepIt: "Want to keep it? Sign in once before then and nothing gets deleted:",
    // One warning per account per due date, however often the job retries.
    occasion: input.deletionDueAt.toISOString().slice(0, 10),
  });
}
