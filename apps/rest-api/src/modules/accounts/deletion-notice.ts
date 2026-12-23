import type { MessagingConfig, TransactionalEmail } from "@repo/posthog/messaging";
import type { Env } from "@/schemas/env";

// The email someone gets before their account is deleted: after 24 months
// without activity (inactivity-email.ts) or after disconnecting StreamWizard on
// Twitch (twitch-disconnect-email.ts). A service notice: no offers, nothing to
// sell, so it may go out as a transactional email to everyone, opt-outs included.

/** How those emails are sent, or null without PostHog's messaging variables. */
export function noticeMessaging(
  env: Pick<Env, "POSTHOG_PROJECT_ID" | "POSTHOG_MESSAGING_API_KEY" | "POSTHOG_API_HOST">,
): MessagingConfig | null {
  if (!env.POSTHOG_PROJECT_ID || !env.POSTHOG_MESSAGING_API_KEY) return null;
  return { host: env.POSTHOG_API_HOST, projectId: env.POSTHOG_PROJECT_ID, apiKey: env.POSTHOG_MESSAGING_API_KEY };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const formatNoticeDate = (date: Date): string => DATE_FORMAT.format(date);

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function deletionNotice(input: {
  templateKey: string;
  userId: string;
  to: string;
  deletionDueAt: Date;
  webAppUrl: string;
  /** Why the account goes. One paragraph. */
  why: string;
  /** What to do to keep it. The sign-in link follows. */
  keepIt: string;
  /** What this email is about, so a retried send isn't a second email. */
  occasion: string;
}): TransactionalEmail {
  const date = formatNoticeDate(input.deletionDueAt);
  const signIn = new URL("/login", input.webAppUrl).toString();
  const intro = [
    "Hey,",
    input.why,
    `On ${date} we delete your account and everything in it: overlays, clip folders, settings, media uploads and the links to your Twitch and Discord. This can't be undone.`,
  ];
  const outro = ["Happy to let it go? You don't need to do anything.", "The StreamWizard team"];
  const text = [...intro, `${input.keepIt} ${signIn}`, ...outro].join("\n\n");
  const link = escapeHtml(signIn);
  const html = [
    ...intro.map((p) => `<p>${escapeHtml(p)}</p>`),
    `<p>${escapeHtml(input.keepIt)} <a href="${link}">${link}</a></p>`,
    ...outro.map((p) => `<p>${escapeHtml(p)}</p>`),
  ].join("\n");
  return {
    templateKey: input.templateKey,
    to: input.to,
    subject: `Your StreamWizard account will be deleted on ${date}`,
    text,
    html,
    distinctId: input.userId,
    idempotencyKey: `${input.templateKey}:${input.userId}:${input.occasion}`,
  };
}
