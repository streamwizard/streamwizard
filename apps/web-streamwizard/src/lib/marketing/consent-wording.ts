// The marketing email question, exactly as the dashboard prompt and Settings
// ask it. Each saved answer records `version`, so an answer can always be
// matched to the words the streamer saw: change the copy, bump the version,
// and keep the old text in git history.
export const MARKETING_EMAIL_WORDING = {
  version: "email-v1",
  question: "Want the occasional email from us?",
  detail:
    "New features, setup tips and the odd offer. Not often, and every email has an unsubscribe link. Change your mind any time in Settings.",
  settingsLabel: "Email me about new features, tips and offers",
  settingsDetail:
    "Not often, and every email has an unsubscribe link. Emails about your own account, like a setup that never finished, can still come.",
} as const;
