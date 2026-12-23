// customId namespace for ticket component interactions. interactionCreate routes
// anything starting with "ticket:" here. Handlers are stateless — they look the
// ticket up by channel id — so buttons keep working across bot restarts.
//
// Shape: "ticket:<action>" or "ticket:<action>:<arg>". The longest arg is a
// category slug ([a-z0-9_], max 32) with a note id behind it, so an id always
// fits Discord's 100 characters.
export const TICKET_IDS = {
  /** Panel button. Bare: ask which category. With a slug: straight to that category's form. */
  create: "ticket:create",
  /** The "which category?" select shown after a bare create. Arg: the id of the note the ticket starts from, if any. */
  pickCategory: "ticket:pick-category",
  /**
   * The form. Arg: "<category slug>", or "<category slug>:<note id>" when the
   * ticket starts from a note (open/pending.ts). A bare one is a form opened
   * before categories left the modal.
   */
  submit: "ticket:submit",
  claim: "ticket:claim",
  release: "ticket:release",
  close: "ticket:close",
  closeConfirm: "ticket:close-confirm",
  /** Opens the reason form instead of closing straight away. */
  closeReason: "ticket:close-reason",
  /** The reason form. */
  closeSubmit: "ticket:close-submit",
  closeCancel: "ticket:close-cancel",
  /** The opener (or an added member) asks staff to close. close_mode = request. */
  closeRequest: "ticket:close-request",
  /** Staff's answer to a request, on the request message. */
  closeAccept: "ticket:close-accept",
  closeReject: "ticket:close-reject",
  /** Rating buttons in the closing DM. Arg: "<ticketId>:<1-5>". Arrives outside any guild. */
  feedback: "ticket:feedback",
  /** The optional comment form after a rating. Arg: the ticket id. */
  feedbackComment: "ticket:feedback-comment",
} as const;

// Intro messages posted before the GitHub integration was removed still carry
// this button. It gets a short reply instead of failing silently.
export const RETIRED_GITHUB_ID = "ticket:github";

export const FIELD_IDS = {
  subject: "subject",
  description: "description",
  category: "category",
  product: "product",
} as const;

export const ticketId = (action: string, ...args: (string | null | undefined)[]) => [action, ...args.filter(Boolean)].join(":");

/** Splits "ticket:create:bug" into the action ("ticket:create") and its arg ("bug"). */
export function parseTicketId(customId: string): { action: string; arg: string | null } {
  const [namespace, name, ...rest] = customId.split(":");
  return { action: `${namespace}:${name ?? ""}`, arg: rest.length > 0 ? rest.join(":") : null };
}
