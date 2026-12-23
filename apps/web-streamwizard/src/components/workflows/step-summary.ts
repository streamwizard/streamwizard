import { getStep } from "@repo/workflows/catalog/registry";

/** A step's one-line summary in plain words, or its label while a setting is missing. */
export function stepSummary(type: string, config: unknown): string {
  const step = getStep(type);
  if (!step) return "This step doesn't exist anymore";
  const parsed = step.config.safeParse(config ?? {});
  return parsed.success ? step.summary(parsed.data as never) : step.label;
}

/** The text a trigger's card shows after "When" ("!hype"), or undefined. It is the streamer's own text. */
export function triggerWhenText(type: string, config: unknown): string | undefined {
  const step = getStep(type);
  const parsed = step?.config.safeParse(config ?? {});
  return parsed?.success ? step?.whenText?.(parsed.data as never) : undefined;
}
