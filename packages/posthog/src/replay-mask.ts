// Session replay masks every piece of text (`maskTextSelector: "*"`). This
// lets one kind through: words we wrote ourselves, such as a step title or a
// button label, so a recording shows which step someone was on.
//
// The recorder calls this for each text node with the node's direct parent
// element, and the text stays only when that parent carries
// data-record="true". Never look further up (closest()): a marked card would
// then let through whatever user content sits inside it.
//
// The rule for whoever adds the attribute: the element's own text must be
// ours. Literal copy and our own constants are fine; a Twitch name, a clip or
// overlay title, chat, or anything typed is not, even as one {variable} among
// literal words, because those words share the same parent.
export const REPLAY_TEXT_ATTRIBUTE = "data-record";

export function maskReplayText(text: string, element?: HTMLElement | null): string {
  if (element?.dataset?.record === "true") return text;
  // What the recorder does without a function: one * per visible character,
  // so the layout and line lengths in the recording stay the same.
  return text.replace(/\S/g, "*");
}
