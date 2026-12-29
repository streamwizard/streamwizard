import type { BuiltMessage, MessageElement } from "./schema";

/** A role members can take themselves in a message: with a button, or from a dropdown. */
export interface PickableRole {
  /** Where the bot looks it up when somebody picks it: the button, or the dropdown it is in. */
  partId: string;
  from: "button" | "dropdown";
  roleId: string;
  label: string;
  /** Roles that come off when somebody takes this one. A dropdown says itself what is picked, so there it is empty. */
  insteadOf: string[];
}

function rolesOf(element: MessageElement): PickableRole[] {
  if (element.type === "roles") {
    return element.roles.map(({ roleId, label }) => ({ partId: element.id, from: "dropdown", roleId, label: label.trim(), insteadOf: [] }));
  }
  if (element.type !== "buttons") return [];
  const buttons = element.buttons.filter((button) => button.kind === "role");
  return buttons.map(({ id, roleId, label }) => ({
    partId: id,
    from: "button",
    roleId,
    label: label.trim(),
    insteadOf: element.onlyOne ? buttons.map((other) => other.roleId).filter((other) => other && other !== roleId) : [],
  }));
}

/** Every role members can take in this message. One that isn't picked yet isn't among them. */
export const pickableRoles = (message: BuiltMessage | null): PickableRole[] =>
  (message?.elements ?? []).flatMap(rolesOf).filter(({ roleId }) => roleId !== "");
