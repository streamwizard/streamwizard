import type { TransactionalEmail } from "@repo/posthog/messaging";
import { deletionNotice, formatNoticeDate } from "@/modules/accounts/deletion-notice";

// The warning an inactive account gets 30 days before it is deleted
// (jobs/inactive-accounts.ts).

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
