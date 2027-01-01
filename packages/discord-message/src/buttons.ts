import { isSnowflake } from "@repo/schemas/ids";

// What a button can do. A link button opens a web address and needs nothing
// from the bot. An action button runs one of the actions below: the builder
// offers them by key, the bot has a handler for every key
// (apps/discord-bot/src/lib/built-buttons.ts), so an admin can only pick
// something the bot knows how to answer. A new action is a row here plus its
// handler. A role button gives a role and a workflow button starts a workflow;
// the builder only offers those two where the app has roles or workflows to pick.
// A birthday button opens the form of the birthdays of a streamer's server.

export interface ButtonActionDefinition {
  key: string;
  /** Name in the builder's action picker. */
  label: string;
  /** What pressing it does, for the admin. */
  description: string;
  /** What a new button with this action says. */
  defaultLabel: string;
}

export const BUTTON_ACTIONS = [
  {
    key: "link_account",
    label: "Link StreamWizard account",
    description:
      "Answers privately, only the member who pressed it sees it: a link to connect their Discord account to StreamWizard, or a note that they are already linked.",
    defaultLabel: "Check link status",
  },
  {
    key: "create_ticket",
    label: "Open a support ticket",
    description:
      "Starts a ticket the same way the ticket panel does: the member picks a category, fills in the form, and gets a private channel. Tickets have to be set up under Discord, Tickets.",
    defaultLabel: "Create Ticket",
  },
] as const satisfies readonly ButtonActionDefinition[];

export type ButtonActionKey = (typeof BUTTON_ACTIONS)[number]["key"];

export const isButtonActionKey = (key: string): key is ButtonActionKey => BUTTON_ACTIONS.some((action) => action.key === key);

export const getButtonAction = (key: string): ButtonActionDefinition | undefined => BUTTON_ACTIONS.find((action) => action.key === key);

export const BUTTON_STYLES = ["primary", "secondary", "success", "danger"] as const;
export type ButtonStyle = (typeof BUTTON_STYLES)[number];

/** Discord's numbers for button styles. Link buttons are always 5. */
export const API_BUTTON_STYLE = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 } as const satisfies Record<ButtonStyle | "link", number>;

// Discord's custom_id, the text a press sends back. It holds everything the
// bot needs, so a button keeps working after a restart:
//
//   built:<action>:<button id>
//   built:role:<button id>:<role id>
//   built:birthday:<button id>
//   wf:<button id>:<name>
//   roles:<dropdown id>
//
// The button id keeps two buttons that do the same apart, which Discord
// insists on in one message. A button id is at most 64 characters (schema.ts),
// so each of these fits.
const BUILT_PREFIX = "built";
const ROLE_ACTION = "role";
const BIRTHDAY_ACTION = "birthday";
const WORKFLOW_PREFIX = "wf";
const ROLE_MENU_PREFIX = "roles";

export const CUSTOM_ID_MAX = 100;

/** What is left for the name when the button id is as long as it can be. */
export const WORKFLOW_BUTTON_NAME_MAX = 32;

export const buttonCustomId = (action: string, buttonId: string): string => `${BUILT_PREFIX}:${action}:${buttonId}`;

/** The action a pressed button asks for. Null when it isn't an action button of ours. */
export function parseButtonCustomId(customId: string): { action: string } | null {
  const [prefix, action] = customId.split(":");
  return prefix === BUILT_PREFIX && action && action !== ROLE_ACTION && action !== BIRTHDAY_ACTION ? { action } : null;
}

/** A name both the button and the workflow can hold: one line, no spaces around it, short enough for the custom id. */
export const isWorkflowButtonName = (name: string): boolean =>
  name.length > 0 && name.length <= WORKFLOW_BUTTON_NAME_MAX && name === name.trim() && !/\p{Cc}/u.test(name);

const isButtonId = (value: string | undefined): value is string => value !== undefined && /^[^:]{1,64}$/.test(value);

export const roleButtonCustomId = (buttonId: string, roleId: string): string => `${BUILT_PREFIX}:${ROLE_ACTION}:${buttonId}:${roleId}`;

/** The role a pressed button is about. Null when it isn't a whole role button id. */
export function parseRoleButtonId(customId: string): { buttonId: string; roleId: string } | null {
  const [prefix, action, buttonId, roleId, ...rest] = customId.split(":");
  if (prefix !== BUILT_PREFIX || action !== ROLE_ACTION || rest.length > 0) return null;
  return isButtonId(buttonId) && isSnowflake(roleId) ? { buttonId, roleId } : null;
}

/** What a birthday button says until somebody changes it. */
export const BIRTHDAY_BUTTON_LABEL = "Add my birthday";

export const birthdayButtonCustomId = (buttonId: string): string => buttonCustomId(BIRTHDAY_ACTION, buttonId);

/** Whether a pressed button opens the birthday form. */
export function isBirthdayButtonId(customId: string): boolean {
  const [prefix, action, buttonId, ...rest] = customId.split(":");
  return prefix === BUILT_PREFIX && action === BIRTHDAY_ACTION && rest.length === 0 && isButtonId(buttonId);
}

export const roleMenuCustomId = (menuId: string): string => `${ROLE_MENU_PREFIX}:${menuId}`;

/** The role dropdown somebody picked from. Null when it isn't one. */
export function parseRoleMenuId(customId: string): { menuId: string } | null {
  const [prefix, menuId, ...rest] = customId.split(":");
  return prefix === ROLE_MENU_PREFIX && rest.length === 0 && isButtonId(menuId) ? { menuId } : null;
}

export const workflowButtonCustomId = (buttonId: string, name: string): string => `${WORKFLOW_PREFIX}:${buttonId}:${name}`;

/** The name a pressed workflow button carries, colons in it included. Null when it isn't a whole workflow button id. */
export function parseWorkflowButtonId(customId: string): { buttonId: string; name: string } | null {
  const [prefix, buttonId, ...nameParts] = customId.split(":");
  const name = nameParts.join(":");
  if (prefix !== WORKFLOW_PREFIX || customId.length > CUSTOM_ID_MAX) return null;
  return isButtonId(buttonId) && isWorkflowButtonName(name) ? { buttonId, name } : null;
}
