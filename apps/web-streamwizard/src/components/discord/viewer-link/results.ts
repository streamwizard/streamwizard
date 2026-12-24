import type { ViewerPurpose, ViewerResults } from "@/server/discord/viewer-link/paths";

interface ResultText {
  title: string;
  /** What is going on, and what to do. */
  text: string;
  /** The button that starts again. */
  again: string;
}

const BUSY: ResultText = {
  title: "Too many tries at once",
  text: "There were a lot of tries from your network in the last minute, so this one didn't count. Wait a minute, then try again.",
  again: "Try again",
};

/** Discord's app can open the way back in another browser than the page was in, and a second press on a slow phone comes after the first one was done. */
const STARTED_ELSEWHERE =
  "It took longer than ten minutes, you were done already, or Discord sent you back to another browser than the one you started in. Try again from this page and it works in this browser. Doing it twice does no harm.";

const CONNECT: Record<ViewerResults["link"], ResultText> = {
  cancelled: {
    title: "You stopped at Discord",
    text: "So nothing is connected and nothing is saved. Slipped? Try again.",
    again: "Try again",
  },
  expired: {
    title: "Start again from here",
    text: STARTED_ELSEWHERE,
    again: "Try again",
  },
  refused: {
    title: "Discord didn't confirm it",
    text: "So we saved nothing. Try again.",
    again: "Try again",
  },
  discord_down: {
    title: "Discord isn't answering",
    text: "We couldn't ask who you are, so we saved nothing. Try again in a few minutes.",
    again: "Try again",
  },
  twitch_down: {
    title: "Twitch isn't answering",
    text: "Discord told us which account is yours, but Twitch didn't give us its name. We saved nothing. Try again in a minute.",
    again: "Try again",
  },
  no_twitch: {
    title: "Discord has no confirmed Twitch account for you",
    text: "We take your Twitch account from your Discord profile, so we know it's really yours. Add it there first:",
    again: "Try again",
  },
  busy: BUSY,
  failed: {
    title: "Something broke on our end",
    text: "We can't tell if your account got connected. Try again in a minute. Doing it twice does no harm.",
    again: "Try again",
  },
};

const DISCONNECT: Record<ViewerResults["unlink"], ResultText> = {
  disconnected: {
    title: "Disconnected",
    text: "We deleted the connection. The roles you got through it come off in the next few minutes. You can close this page and go back to Discord.",
    again: "Disconnect another account",
  },
  not_connected: {
    title: "Nothing to disconnect",
    text: "This Discord account isn't connected to a Twitch account. Looking for another one? Log in to Discord with that account in this browser, then try again.",
    again: "Try again",
  },
  cancelled: {
    title: "You stopped at Discord",
    text: "So nothing changed. Without Discord we can't tell which connection is yours.",
    again: "Try again",
  },
  expired: {
    title: "Start again from here",
    text: STARTED_ELSEWHERE,
    again: "Try again",
  },
  refused: { title: "Discord didn't confirm it", text: "So nothing changed. Try again.", again: "Try again" },
  discord_down: {
    title: "Discord isn't answering",
    text: "We couldn't ask who you are, so nothing changed. Try again in a few minutes.",
    again: "Try again",
  },
  busy: BUSY,
  failed: {
    title: "Something broke on our end",
    text: "We can't tell if your account got disconnected. Try again in a minute.",
    again: "Try again",
  },
};

const TEXTS: Record<ViewerPurpose, Partial<Record<string, ResultText>>> = { link: CONNECT, unlink: DISCONNECT };

/** The words for a `result` in the address, or null for one that isn't ours. */
export const viewerResult = (purpose: ViewerPurpose, code: unknown): ResultText | null =>
  typeof code === "string" && Object.hasOwn(TEXTS[purpose], code) ? (TEXTS[purpose][code] ?? null) : null;
