import { valueKey } from "@repo/workflows/catalog/state";
import { checkIn, deathCounter, type WorkflowTemplate } from "@repo/workflows/templates/templates";

const STARTERS: readonly WorkflowTemplate[] = [deathCounter, checkIn];

export type Starter = Pick<WorkflowTemplate, "slug" | "name" | "description" | "icon">;

/** Ready-made workflows that come with a saved value, without those whose value the streamer already has. */
export function startersLeft(have: { channel: ReadonlySet<string>; viewer: ReadonlySet<string> }): Starter[] {
  return STARTERS.filter((starter) => !starter.values?.some((value) => have[value.scope].has(valueKey(value.name)))).map(
    ({ slug, name, description, icon }) => ({ slug, name, description, icon }),
  );
}
