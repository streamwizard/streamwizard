/** The part of the page a refusal is about, so it shows there. */
export type MessageField = "channel" | "message" | "timing";

/** Why something wasn't saved or posted, and what to do about it. */
export interface Refusal {
  field: MessageField;
  text: string;
}
