import type { MessagingConfig, TransactionalEmail } from "@repo/posthog/messaging";
import { noticeHtml } from "@/modules/accounts/notice-layout";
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

export function deletionNotice(input: {
  templateKey: string;
  userId: string;
  to: string;
  deletionDueAt: Date;
  webAppUrl: string;
  /** Why the account goes. One paragraph. */
  why: string;
  /** What to do to keep it, without a full stop. The sign-in link follows. */
  keepIt: string;
  /** What this email is about, so a retried send isn't a second email. */
  occasion: string;
}): TransactionalEmail {
  const date = formatNoticeDate(input.deletionDueAt);
  const signIn = new URL("/login", input.webAppUrl).toString();
  const greeting = "Hey,";
  const paragraphs = [
    input.why,
    `On ${date} we delete your account and everything in it: overlays, clip folders, settings, media uploads and the links to your Twitch and Discord. This can't be undone.`,
  ];
  const keepTitle = "Want to keep it?";
  const closing = "Happy to let it go? You don't need to do anything.";
  const signature = "The StreamWizard team";
  const footer = "You get this because you have a StreamWizard account.";
  const text = [greeting, ...paragraphs, `${keepTitle} ${input.keepIt}: ${signIn}`, closing, signature, footer].join("\n\n");
  const html = noticeHtml({
    preview: `${keepTitle} ${input.keepIt}.`,
    label: "About your account",
    title: `Your account will be deleted on ${date}`,
    greeting,
    paragraphs,
    action: { title: keepTitle, body: `${input.keepIt}.`, button: "Keep my account", url: signIn },
    closing,
    signature,
    footer,
  });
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
