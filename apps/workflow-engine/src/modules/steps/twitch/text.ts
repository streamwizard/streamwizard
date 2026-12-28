import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { TEST_CHAT_TAG } from "@repo/workflows/try-it-preview";
import { readPath } from "@repo/workflows/lib/path";
import { resolveTemplate, type TemplateScope, UnknownVariableError } from "@repo/workflows/variables/resolve";
import { StepError } from "../types";

/** Resolves a step's text, tagging "Try it" runs so viewers know it's a test. `maxValueLength`: for a step that needs all of what somebody typed. */
export function stepText(template: string, scope: TemplateScope, test: boolean, maxLength = 500, maxValueLength?: number): string {
  let text: string;
  try {
    text = resolveTemplate(template, scope, { maxLength: test ? maxLength - TEST_CHAT_TAG.length : maxLength, maxValueLength });
  } catch (error) {
    if (error instanceof UnknownVariableError) {
      throw new StepError("A value used in this step isn't available for this event.", false, { cause: error });
    }
    throw error;
  }
  return test ? `${TEST_CHAT_TAG}${text}` : text;
}

/** A Twitch user id from a person field ("{{ event.from.id }}"), or null when it isn't one. */
export function stepPersonId(template: string, scope: TemplateScope): string | null {
  const id = stepText(template, scope, false, 50);
  return /^\d{1,20}$/.test(id) ? id : null;
}

/** For steps that would shut our bot out of the channel: it posts the messages and hears the chat. */
export function botLeftAlone(userId: string): { skip: string } | null {
  return userId === STREAMWIZARD_BOT_USER_ID ? { skip: "That's the StreamWizard bot, so we left it alone." } : null;
}

const NAME_TOKEN = /^\{\{\s*([A-Za-z0-9_.-]+)\.name\s*(?:\|[^}]*)?\}\}$/;

/**
 * The account id next to an inserted name ("{{ event.from.name }}"), or null
 * for typed text. A display name can be in another script than the username,
 * so it can't always be looked up.
 */
export function stepNamedPersonId(template: string, scope: TemplateScope): string | null {
  const person = NAME_TOKEN.exec(template.trim())?.[1];
  const id = person ? readPath(scope, `${person}.id`) : undefined;
  return typeof id === "string" && /^\d{1,20}$/.test(id) ? id : null;
}
