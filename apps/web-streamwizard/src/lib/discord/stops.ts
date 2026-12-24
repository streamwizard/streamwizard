/** Why a server of somebody's own can't be changed right now. */
export type ServerStop =
  /** The bot left. What we saved stays for 30 days. */
  | "removed"
  /** Discord says the bot isn't in it, and our own list doesn't know that yet. */
  | "bot_gone"
  /** Staff switched the bot off there. */
  | "blocked"
  /** The Discord account that added the bot can't manage the server any more. */
  | "access_lost"
  /** No plan that counts. */
  | "no_plan"
  /** Discord didn't answer, so we don't know. */
  | "not_answering";

interface StopText {
  /** Two or three words for a card. */
  state: string;
  /** What is going on and what to do. Also the answer of an action. */
  text: string;
  /** Adding the bot again is what helps. */
  addAgain: boolean;
}

export const SERVER_STOPS: Record<ServerStop, StopText> = {
  removed: {
    state: "Bot removed",
    text: "The bot isn't in this server any more. Add it again within 30 days of when it left, and your settings are still here.",
    addAgain: true,
  },
  bot_gone: {
    state: "Bot removed",
    text: "Discord says the bot isn't in this server any more. Add it again to go on where you left off.",
    addAgain: true,
  },
  access_lost: {
    state: "Paused",
    text: "The Discord account that added the bot can't manage this server any more, so nothing new starts. Add the bot again with an account that has Manage Server. If nobody does, the bot leaves after 14 days.",
    addAgain: true,
  },
  blocked: {
    state: "Switched off",
    text: "We switched the bot off for this server, and it leaves the server. Think that's wrong? Open a ticket in our Discord.",
    addAgain: false,
  },
  no_plan: {
    state: "Paused",
    text: "Your invite for the Discord bot has ended, so nothing new starts, and the bot leaves after 14 days.",
    addAgain: false,
  },
  not_answering: {
    state: "Not sure",
    text: "Discord doesn't answer, so we can't check that you still manage this server. Your settings are as you left them. Try again in a minute.",
    addAgain: false,
  },
};
