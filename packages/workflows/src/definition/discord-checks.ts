import type { StepDef } from "../catalog/types";
import { isFieldShown } from "../catalog/types";
import { readPing } from "../catalog/discord-fields";
import { discordGiveRole, discordRemoveRole } from "../catalog/discord-members";
import { discordEditMessage } from "../catalog/discord-messages";
import { discordMemberLeft } from "../catalog/discord-triggers";
import { templatePaths } from "../variables/resolve";
import { BUTTON_EVENT, hasButton, type WaitSettings } from "../waits/waits";
import type { WorkflowDefinition, WorkflowNode } from "./schema";
import type { SettingProblem } from "./setting-problems";
import { stepsBefore, type WorkflowVariable } from "./variables";

/**
 * What the save check knows about Discord beside each step's own schema. A
 * Twitch id and a Discord id are both a row of digits, so a value of the
 * wrong kind would only show up as "nobody found" when the workflow runs.
 */

/** Which kind of value a setting takes, by the marker on the output. */
const NEEDS = {
  discord_user: { marker: "discordPerson", problem: "takes someone from Discord, and this value isn't one. Pick another one." },
  discord_channel: { marker: "discordChannel", problem: "takes a Discord channel, and this value isn't one. Pick another one." },
  discord_message: { marker: "discordMessage", problem: "takes a message this workflow sent, and this value isn't one. Pick another one." },
  discord_poll: { marker: "discordPoll", problem: "takes a Discord poll this workflow started, and this value isn't one. Pick another one." },
} as const;

/** Settings that hold a value of the wrong kind: a Twitch viewer where a Discord member goes, and the other way round. */
function wrongValues(step: StepDef, config: Record<string, unknown>, variables: ReadonlyMap<string, WorkflowVariable>): SettingProblem[] {
  return step.fields.flatMap((field): SettingProblem[] => {
    const value = config[field.key];
    if (typeof value !== "string" || !isFieldShown(field, config, step)) return [];
    // A value that isn't there at all is told about elsewhere (unknown_variable).
    const used = templatePaths(value).flatMap((path) => variables.get(path) ?? []);
    if (field.input === "user") {
      return used.some((variable) => variable.discordPerson)
        ? [{ field: field.key, message: `"${field.label}" takes someone from Twitch, and this value is a Discord member. Look up their Twitch account in a step before this one.` }]
        : [];
    }
    if (field.input === "discord_ping") {
      return readPing(value)?.kind === "member" && used.some((variable) => !variable.discordPerson)
        ? [{ field: field.key, message: `"${field.label}" ${NEEDS.discord_user.problem}` }]
        : [];
    }
    if (field.input !== "discord_user" && field.input !== "discord_channel" && field.input !== "discord_message" && field.input !== "discord_poll") return [];
    const { marker, problem } = NEEDS[field.input];
    return used.some((variable) => !variable[marker]) ? [{ field: field.key, message: `"${field.label}" ${problem}` }] : [];
  });
}

const ROLE_STEPS: ReadonlySet<string> = new Set([discordGiveRole.type, discordRemoveRole.type]);

/** A role for the person whose leaving started the workflow. */
function roleForSomebodyGone({ type, config }: WorkflowNode, def: WorkflowDefinition): SettingProblem[] {
  if (!ROLE_STEPS.has(type) || config.personFrom === "twitch" || !def.nodes.some((node) => node.type === discordMemberLeft.type)) return [];
  if (typeof config.memberId !== "string" || !templatePaths(config.memberId).includes("event.member.id")) return [];
  return [{ field: "memberId", message: "They left your server, so they can't get or lose a role there. Pick someone else, or remove this step." }];
}

/** Discord lets nobody change a poll, so an edit of one would always fail. */
function editedPoll({ type, config }: WorkflowNode, variables: ReadonlyMap<string, WorkflowVariable>): SettingProblem[] {
  if (type !== discordEditMessage.type || typeof config.messageId !== "string") return [];
  return templatePaths(config.messageId).some((path) => variables.get(path)?.discordPoll)
    ? [{ field: "messageId", message: "Discord doesn't let anyone change a poll. Pick another message, or end or delete the poll." }]
    : [];
}

/** A "Wait for" step that can never end well: a button that no message before it has. */
function endlessWait(node: WorkflowNode, def: WorkflowDefinition): SettingProblem[] {
  const { event, button } = node.config as WaitSettings;
  const problems: SettingProblem[] = [];
  if (event === BUTTON_EVENT) {
    const before = stepsBefore(def, node.id);
    if (!def.nodes.some((other) => before.has(other.id) && hasButton(other, button))) {
      problems.push({
        field: "button",
        message: button ? `No Discord message before this step has a button called "${button}". Add the button there, or check the name.` : "No Discord message before this step has a button. Add one there first.",
      });
    }
  }
  return problems;
}

/** `variables`: every value of the workflow by its path. The node's settings must have passed the step's own schema. */
export function discordProblems(
  node: WorkflowNode,
  { step, def, variables }: { step: StepDef; def: WorkflowDefinition; variables: ReadonlyMap<string, WorkflowVariable> },
): SettingProblem[] {
  return [...wrongValues(step, node.config, variables), ...roleForSomebodyGone(node, def), ...editedPoll(node, variables), ...(node.type === "flow.wait_for" ? endlessWait(node, def) : [])];
}
