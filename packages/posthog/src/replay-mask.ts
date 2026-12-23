import { cleanAddress, isAddress } from "./lib/page-address";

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

// What the recorder does without a function: one * per visible character,
// so the layout and line lengths in the recording stay the same.
const mask = (text: string) => text.replace(/\S/g, "*");

export function maskReplayText(text: string, element?: HTMLElement | null): string {
  if (element?.dataset?.record === "true") return text;
  return mask(text);
}

// Attributes that hold words: the title of a clip, the name of its creator or
// of a layer, what someone typed. Left out of clicks and masked in recordings,
// whoever wrote them.
export const TEXT_ATTRIBUTES = [
  "title",
  "aria-label",
  "alt",
  "placeholder",
  "aria-description",
  "aria-valuetext",
  // A word in the workflow editor, with the text to use when it is empty.
  "data-token",
  // The words a search list (cmdk) finds an option by.
  "data-value",
  // The name a file gets, which is the title of the clip.
  "download",
];

// content: a page's description, such as that of a VOD. srcdoc: a widget with
// its settings filled in. value: what an option in a list stands for.
const HIDDEN_IN_REPLAY = new Set([...TEXT_ATTRIBUTES, "content", "srcdoc", "value"]);
const ADDRESS_ATTRIBUTES = new Set(["href", "src", "rr_src", "action", "formaction"]);

export function maskReplayAttribute(name: string, value: string, element?: Element): string {
  const attribute = name.toLowerCase();
  if (HIDDEN_IN_REPLAY.has(attribute)) return mask(value);
  // Not on <link>: the replay loads a stylesheet from its address.
  const isPage = ADDRESS_ATTRIBUTES.has(attribute) && isAddress(value) && element?.tagName.toUpperCase() !== "LINK";
  return isPage ? cleanAddress(value) : value;
}
