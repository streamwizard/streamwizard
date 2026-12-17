import { resolveTemplate, type TemplateScope, UnknownVariableError } from "@repo/workflows/variables/resolve";
import { StepError } from "../types";

/** Resolves a step's text, tagging "Try it" runs so viewers know it's a test. */
export function stepText(template: string, scope: TemplateScope, test: boolean, maxLength = 500): string {
  let text: string;
  try {
    text = resolveTemplate(template, scope, { maxLength: test ? maxLength - 7 : maxLength });
  } catch (error) {
    if (error instanceof UnknownVariableError) {
      throw new StepError("A value used in this step isn't available for this event.", false, { cause: error });
    }
    throw error;
  }
  return test ? `[test] ${text}` : text;
}
