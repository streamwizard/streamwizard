// Pure: text with `inline code` split into parts, so a renderer can wrap the
// code parts in <code> without parsing Markdown or setting HTML. Used for the
// commands, settings and install notes on a challenge page.

export interface TextPart {
  text: string;
  code: boolean;
}

/** "Type `/challenge start`" -> text "Type ", code "/challenge start". A backtick without a partner stays as text. */
export function codeParts(text: string): TextPart[] {
  const pieces = text.split("`");
  // An even number of pieces means one backtick has no partner: glue it back on.
  if (pieces.length % 2 === 0) {
    const last = pieces.pop()!;
    pieces[pieces.length - 1] += `\`${last}`;
  }
  return pieces.map((piece, index) => ({ text: piece, code: index % 2 === 1 })).filter((part) => part.text !== "");
}
