import type { MessagingConfig, TransactionalEmail } from "@repo/posthog/messaging";
import type { Env } from "@/schemas/env";

// The warning an inactive account gets 30 days before it is deleted
// (jobs/inactive-accounts.ts). A service notice: no offers, nothing to sell,
// so it may go out as a transactional email to everyone, opt-outs included.

type WarningEnv = Pick<
  Env,
  "INACTIVE_ACCOUNT_DELETION_ENABLED" | "POSTHOG_PROJECT_ID" | "POSTHOG_MESSAGING_API_KEY" | "POSTHOG_API_HOST"
>;

/**
 * How the inactive-accounts job sends its warnings, or null when the job must
 * stay off: it is not switched on, or there is no way to send email.
 */
export function inactivityMessaging(env: WarningEnv): MessagingConfig | null {
  if (env.INACTIVE_ACCOUNT_DELETION_ENABLED !== "true") return null;
  if (!env.POSTHOG_PROJECT_ID || !env.POSTHOG_MESSAGING_API_KEY) return null;
  return { host: env.POSTHOG_API_HOST, projectId: env.POSTHOG_PROJECT_ID, apiKey: env.POSTHOG_MESSAGING_API_KEY };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function inactivityWarningEmail(input: {
  userId: string;
  to: string;
  lastActiveAt: Date;
  deletionDueAt: Date;
  webAppUrl: string;
}): TransactionalEmail {
  const date = DATE_FORMAT.format(input.deletionDueAt);
  const signIn = new URL("/login", input.webAppUrl).toString();
  const subject = `Your StreamWizard account will be deleted on ${date}`;
  const intro = [
    "Hey,",
    `You haven't used StreamWizard since ${DATE_FORMAT.format(input.lastActiveAt)}: no sign-in and no stream with it. We delete accounts after 24 months without activity, because we don't keep data nobody uses.`,
    `On ${date} we delete your account and everything in it: overlays, clip folders, settings, media uploads and the links to your Twitch and Discord. This can't be undone.`,
  ];
  const keepIt = "Want to keep it? Sign in once before then and nothing gets deleted:";
  const outro = ["Happy to let it go? You don't need to do anything.", "The StreamWizard team"];
  const text = [...intro, `${keepIt} ${signIn}`, ...outro].join("\n\n");
  const link = escapeHtml(signIn);
  const html = [
    ...intro.map((p) => `<p>${escapeHtml(p)}</p>`),
    `<p>${escapeHtml(keepIt)} <a href="${link}">${link}</a></p>`,
    ...outro.map((p) => `<p>${escapeHtml(p)}</p>`),
  ].join("\n");
  return {
    templateKey: "inactivity-warning",
    to: input.to,
    subject,
    text,
    html,
    distinctId: input.userId,
    // One warning per account per due date, however often the job retries.
    idempotencyKey: `inactivity-warning:${input.userId}:${input.deletionDueAt.toISOString().slice(0, 10)}`,
  };
}
