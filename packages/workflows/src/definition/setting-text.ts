import { formatSeconds } from "../catalog/flow";
import type { FieldDef } from "../catalog/types";

/** Settings whose text is the same everywhere: they hold no values (@) and nothing of the streamer's own account. */
export type PlainInput = "text" | "number" | "boolean" | "select" | "duration_seconds" | "choices";

export function plainSettingText(field: Pick<FieldDef, "options">, input: PlainInput, raw: unknown): string | null {
  switch (input) {
    case "select":
      return field.options?.find((option) => option.value === raw)?.label ?? String(raw);
    case "boolean":
      return raw === true ? "Yes" : "No";
    case "choices":
      return Array.isArray(raw) ? raw.join(", ") : null;
    case "duration_seconds":
      return typeof raw === "number" ? formatSeconds(raw) : null;
    case "text":
    case "number":
      return String(raw);
  }
}
