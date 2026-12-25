/** What the database keeps of a panel's name. */
export const PANEL_NAME_MAX = 60;
export const PANEL_TITLE_MAX = 256;
/** Discord takes more, but nobody reads it above a button. */
export const PANEL_TEXT_MAX = 2000;

/** How long a ticket can be quiet, and a question to close it stay open, in hours. */
export const QUIET_CHOICES = [
  { value: 12, label: "12 hours" },
  { value: 24, label: "1 day" },
  { value: 48, label: "2 days" },
  { value: 72, label: "3 days" },
  { value: 168, label: "1 week" },
  { value: 336, label: "2 weeks" },
] as const;

/** How long before somebody can open the next one about the same subject, in seconds. */
export const WAIT_CHOICES = [
  { value: 0, label: "No wait" },
  { value: 60, label: "1 minute" },
  { value: 300, label: "5 minutes" },
  { value: 900, label: "15 minutes" },
  { value: 3600, label: "1 hour" },
  { value: 21600, label: "6 hours" },
  { value: 86400, label: "1 day" },
  { value: 604800, label: "1 week" },
] as const;

/** Discord's slow mode: how long a member waits before the next message, in seconds. */
export const SLOW_MODE_CHOICES = [
  { value: 0, label: "Off" },
  { value: 5, label: "5 seconds" },
  { value: 10, label: "10 seconds" },
  { value: 30, label: "30 seconds" },
  { value: 60, label: "1 minute" },
  { value: 300, label: "5 minutes" },
  { value: 900, label: "15 minutes" },
  { value: 3600, label: "1 hour" },
] as const;

/** The choice that is closest to what is saved, which can be any number. */
export const nearest = <T extends number>(choices: readonly { value: T }[], saved: number): T =>
  choices.reduce((best, choice) => (Math.abs(choice.value - saved) < Math.abs(best.value - saved) ? choice : best)).value;

/** Who can close a ticket: the values of discord_ticket_settings.close_mode. */
export const CLOSE_MODES = [
  { value: "staff_only", label: "Only your team" },
  { value: "request", label: "Your team, and members can ask for it" },
  { value: "either", label: "Your team and the member" },
] as const;
export type CloseMode = (typeof CLOSE_MODES)[number]["value"];

/** How people pick what their ticket is about. */
export const PANEL_LAYOUTS = [
  { value: "button", label: "One button, then a list" },
  { value: "buttons", label: "A button for each subject" },
  { value: "menu", label: "A list under the text" },
] as const;

/** The kinds of question a streamer can add. */
export const QUESTION_TYPES = [
  { value: "short", label: "Short answer" },
  { value: "long", label: "Long answer" },
  { value: "list", label: "Pick from a list" },
  { value: "files", label: "Screenshots or files" },
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number]["value"];
