import { TEST_CHAT_TAG } from "@repo/workflows/try-it-preview";
import { resolveTemplate, type TemplateScope, UnknownVariableError } from "@repo/workflows/variables/resolve";
import { StepError } from "../types";

/** Resolves a step's text, tagging "Try it" runs so viewers know it's a test. */
export function stepText(template: string, scope: TemplateScope, test: boolean, maxLength = 500): string {
  let text: string;
  try {
    text = resolveTemplate(template, scope, { maxLength: test ? maxLength - TEST_CHAT_TAG.length : maxLength });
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
