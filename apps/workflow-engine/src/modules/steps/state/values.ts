import { outputValue, NOT_A_NUMBER, NOT_YES_NO, ValueProblem } from "@repo/workflows/definition/value-update";
import { cutText } from "@repo/workflows/lib/text";
import { UnknownVariableError } from "@repo/workflows/variables/resolve";
import { StateRefusedError, StepError, type StepOutputValues } from "../types";

/** Shared pieces of the state steps: showing values, and turning a refusal into words. What a step makes of a value is in definition/value-update. */

/** Works out a value; what the step can't do fails it with the reason, without a retry. */
export function work<T>(out: () => T): T {
  try {
    return out();
  } catch (error) {
    if (error instanceof ValueProblem) throw new StepError(error.message, false, { cause: error });
    if (error instanceof UnknownVariableError) throw new StepError("A value used in this step isn't available for this event.", false, { cause: error });
    throw error;
  }
}

/** Short text for a value in a run's history line. */
export function shown(value: unknown): string {
  const output = outputValue(value);
  if (output === null || output === "") return "empty";
  if (typeof output === "boolean") return output ? "Yes" : "No";
  return cutText(String(output), 60);
}

/**
 * Runs a state call. A refusal from the database fails the step with its
 * reason (no retry: it won't change); anything else is retried.
 */
export async function stateCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof StateRefusedError) {
      switch (error.refusal) {
        case "not_a_number":
          throw new StepError(NOT_A_NUMBER, false, { cause: error });
        case "not_yes_no":
          throw new StepError(NOT_YES_NO, false, { cause: error });
        case "no_definition":
          throw new StepError("That value doesn't exist anymore.", false, { cause: error, note: "viewer_value_missing" });
        default:
          throw new StepError("That value couldn't be saved: your saved values are full, or it's too long.", false, { cause: error, note: "state_limit" });
      }
    }
    throw new StepError("The value couldn't be read or saved.", true, { cause: error });
  }
}

export function valueOutputs(value: unknown, exists: boolean): StepOutputValues {
  return { value: outputValue(value), exists };
}
