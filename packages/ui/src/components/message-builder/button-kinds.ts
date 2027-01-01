import { BIRTHDAY_BUTTON_LABEL, BUTTON_ACTIONS, createButton, type ButtonActionDefinition, type ButtonStyle, type MessageButton } from "@repo/discord-message";
import type { ButtonChoices } from "./types";

// Which kinds of button the form offers, and what a button becomes when its
// kind changes. Pure, so it is tested without a DOM.

export type ButtonKind = MessageButton["kind"];

const KIND_NAME: Record<ButtonKind, string> = {
  link: "Opens a link",
  action: "Runs an action",
  role: "Gives a role",
  workflow: "Starts a workflow",
  birthday: "Asks a birthday",
};

/** What a button says until someone types a label. */
export const NEW_BUTTON_LABEL = "New button";
export const newButton = (): MessageButton => createButton({ kind: "link", label: NEW_BUTTON_LABEL, url: "" });

export const offeredActions = ({ actions }: ButtonChoices): ButtonActionDefinition[] =>
  BUTTON_ACTIONS.filter((action) => !actions || actions.includes(action.key));

/** The kinds to pick from. A button keeps showing the kind it has, also where that isn't offered. */
export function offeredKinds(choices: ButtonChoices, current: ButtonKind): { kind: ButtonKind; name: string }[] {
  const offered: Record<ButtonKind, boolean> = {
    link: true,
    action: offeredActions(choices).length > 0,
    role: choices.roles !== undefined,
    workflow: choices.workflows !== undefined,
    birthday: choices.birthdays === true,
  };
  return (Object.keys(KIND_NAME) as ButtonKind[]).filter((kind) => offered[kind] || kind === current).map((kind) => ({ kind, name: KIND_NAME[kind] }));
}

/** The button as another kind, keeping what both have. */
export function withKind(button: MessageButton, kind: ButtonKind, choices: ButtonChoices): MessageButton {
  if (kind === button.kind) return button;
  const base = { id: button.id, label: button.label };
  const style: ButtonStyle = button.kind === "link" ? "primary" : button.style;
  if (kind === "link") return { ...base, kind, url: "" };
  if (kind === "role") return { ...base, kind, roleId: "", style };
  if (kind === "workflow") return { ...base, kind, name: "", style };
  // A button nobody named yet takes the wording of what it does.
  const named = button.label.trim() !== "" && button.label !== NEW_BUTTON_LABEL;
  if (kind === "birthday") return { ...base, label: named ? button.label : BIRTHDAY_BUTTON_LABEL, kind, style };
  const [action] = offeredActions(choices);
  return { ...base, label: named ? button.label : (action?.defaultLabel ?? button.label), kind, action: action?.key ?? "", style };
}
