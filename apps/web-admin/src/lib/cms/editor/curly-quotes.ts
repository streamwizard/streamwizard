// Which way a quote curls while someone types, and which ones stay straight.
// Decided from the text of the block up to the caret, so it can be tested
// without an editor and costs the same in a long guide as in a short one.
//
// Straight on purpose: whatever a reader copies (code, chat commands,
// addresses) and measurements like 5'10" and 27".

export interface QuoteFix {
  /** Index in the text. */
  at: number;
  char: string;
}

type Quote = '"' | "'";
const CURLY: Record<Quote, { open: string; close: string }> = {
  '"': { open: "“", close: "”" },
  "'": { open: "‘", close: "’" },
};

/** Nothing, a space, a bracket or another opening quote: what follows is the start of something. */
const STARTS = /(?:^|[\s([{<“‘])$/;
/** After one of these a quote can be either. An open one decides. */
const EITHER = /[-–—/:=+|]$/;
/** Markdown that isn't formatting yet, like the stars in **"Hi"**. */
const UNFINISHED_MARKS = /(?<=^|[\s([{“‘])[*_~]+$/;

/** "!title" or "/ban" at the start of the line: all of it is the command. */
const COMMAND_LINE = /^\s*[!/]\p{L}/u;
/** The same further on in a line, up to the space after it. */
const COMMAND = /(?<=^|[\s([{])[!/]\p{L}[\p{L}\p{N}_/-]*\s?$/u;
const LINK_ADDRESS = /\]\(\S*$/;
const WEB_ADDRESS = /(?<=^|[\s([{])(?:https?:\/\/|www\.)\S*$/i;

const FEET_BEFORE_INCHES = /\d\s?'\s?[\d.]+$/;
const NUMBER = /\p{N}$/u;

/** How a quote that is still open at the end of `text` was written. Null when none is. */
function openQuote(text: string, quote: Quote): "curly" | "straight" | null {
  const { open, close } = CURLY[quote];
  let state: "curly" | "straight" | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === open) state = "curly";
    // In "streamer’s" it is an apostrophe.
    else if (char === close && !(quote === "'" && /[\p{L}\p{N}]/u.test(text[i + 1] ?? ""))) state = null;
    else if (char === '"' && quote === '"') {
      const before = text.slice(Math.max(0, i - 1), i);
      if (STARTS.test(before)) state = "straight";
      else if (state || !NUMBER.test(before)) state = null;
    }
  }
  return state;
}

/** What to write for a quote typed after `text`: a curly one, or null to leave it as it is. */
function curl(text: string, quote: Quote): string | null {
  const line = text.slice(text.lastIndexOf("\n") + 1);
  if (COMMAND_LINE.test(line) || LINK_ADDRESS.test(line)) return null;
  // Inline code that isn't closed yet.
  if ((line.split("`").length - 1) % 2 === 1) return null;

  const { open, close } = CURLY[quote];
  const before = line.replace(UNFINISHED_MARKS, "");
  const state = openQuote(text, quote);
  if (state !== "curly" && COMMAND.test(line)) return null;
  // Someone wanted the first one straight, or it is what a command says.
  const inStraight = openQuote(text, '"') === "straight";
  if (inStraight && quote === "'") return null;
  // The second of two in a row closes the first.
  if (!before.endsWith(open)) {
    if (STARTS.test(before) || (EITHER.test(before) && state === null)) return open;
  }
  if (inStraight) return null;
  if (quote === '"' && FEET_BEFORE_INCHES.test(line)) return null;
  if (state !== "curly" && (NUMBER.test(line) || (quote === "'" && WEB_ADDRESS.test(line)))) return null;
  return close;
}

/** Quotes that turn out to be an apostrophe once more is typed. The first group is what comes before the quote. */
const APOSTROPHES = [
  // the ’90s
  /(^|[\s([{“])‘\d0s$/,
  // get ’em, ’til then
  /(^|[\s([{“])‘(?:cause|em|til|tis|twas)[\s.,;:!?…)\]}”]$/i,
  // OBS 30’s settings. Until the "s" it could have been feet.
  /(\p{N})'s$/u,
];
/** Whether typing this can change a quote. Quick, because every key press asks. */
export const MAY_CURL = /["'s\s.,;:!?…)\]}”]/;

/** What changes about the quotes in `text` now that everything from `typedFrom` on was typed. */
export function curlQuotes(text: string, typedFrom: number): QuoteFix[] {
  const chars = text.split("");
  const fixes: QuoteFix[] = [];
  const fix = (at: number, char: string) => {
    chars[at] = char;
    fixes.push({ at, char });
  };
  for (let i = typedFrom; i < chars.length; i++) {
    const typed = chars[i]!;
    if (!MAY_CURL.test(typed)) continue;
    const before = chars.slice(0, i).join("");
    if (typed === '"' || typed === "'") {
      const char = curl(before, typed);
      if (char) fix(i, char);
      continue;
    }
    for (const pattern of APOSTROPHES) {
      const match = pattern.exec(before + typed);
      if (!match) continue;
      const at = match.index + match[1]!.length;
      // Still straight in a command or in code, and not only because of the number before it.
      if (chars[at] === "‘" || curl(`${before.slice(0, at - 1)}x`, "'")) fix(at, "’");
    }
  }
  return fixes;
}

/** The part of `after` that `before` doesn't have, as the start and end of it. */
export function addedText(before: string, after: string): { from: number; to: number } {
  const most = Math.min(before.length, after.length);
  let from = 0;
  while (from < most && before[from] === after[from]) from++;
  let same = 0;
  while (same < most - from && before.at(-1 - same) === after.at(-1 - same)) same++;
  return { from, to: after.length - same };
}
