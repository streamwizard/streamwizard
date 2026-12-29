/** What the bot tells the members before it counts them one by one. The streamer sees it before it is posted. */
export const MEMBER_NOTICE = [
  "**This server now counts how active its members are**",
  "Per day we count how many messages you send, how many reactions you give and how long you talk in voice. The people who run this server see it on their dashboard.",
  "What you write is never saved, and neither is the channel. Your numbers go after 90 days, or when you leave.",
  "See yours with `/rank`. Don't want to be counted? Use `/privacy delete`: that also deletes what is saved.",
].join("\n\n");

/** The same as somebody reads it, without the marks of Discord. */
export const memberNoticeLines = (): string[] => MEMBER_NOTICE.replaceAll(/\*\*|`/g, "").split("\n\n");
