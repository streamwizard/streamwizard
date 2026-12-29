import type { z } from "zod";
import { GROUP_FIELD_TYPE, type WidgetFieldDef, type WidgetFieldSchema } from "@repo/ui/overlay";
import { widgetFieldSchema, widgetFieldsSchema } from "@/schemas/widgets";

type ParsedFieldDef = z.infer<typeof widgetFieldSchema>;

/**
 * The definition in the shape the inspector reads. Dropdown options may be
 * written as a plain object { value: label }; those become the canonical array
 * [{ value, label }], so downstream code can always call .map().
 */
function canonicalField(def: ParsedFieldDef): WidgetFieldDef {
  if (def.type === GROUP_FIELD_TYPE) return { ...def, fields: canonicalFields(def.fields ?? {}) } as WidgetFieldDef;
  if (def.type === "dropdown" && def.options && !Array.isArray(def.options)) {
    return {
      ...def,
      options: Object.entries(def.options).map(([value, label]) => ({ value, label })),
    } as WidgetFieldDef;
  }
  return def as WidgetFieldDef;
}

function canonicalFields(fields: Record<string, ParsedFieldDef>): WidgetFieldSchema {
  return Object.fromEntries(Object.entries(fields).map(([key, def]) => [key, canonicalField(def)]));
}

/**
 * The Fields tab's text as field definitions, or what the author has to fix
 * first. The problem names the field it is in.
 */
export function parseWidgetFields(
  json: string,
): { fields: WidgetFieldSchema; problem: null } | { fields: null; problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { fields: null, problem: "The Fields tab isn't valid JSON" };
  }
  const parsed = widgetFieldsSchema.safeParse(raw);
  if (parsed.success) return { fields: canonicalFields(parsed.data), problem: null };

  const issue = parsed.error.issues[0]!;
  // Path of a field inside groups: ["colors", "fields", "accent", "options"].
  const key = issue.path.filter((_, i) => i % 2 === 0).at(-1);
  return { fields: null, problem: key === undefined ? issue.message : `Field "${String(key)}": ${issue.message}` };
}

/**
 * Field definitions of a stored widget. Leaves out the ones the inspector
 * can't draw, so an older row with one bad field still opens in the editor.
 */
export function readWidgetFields(raw: unknown): WidgetFieldSchema {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: WidgetFieldSchema = {};
  for (const [key, def] of Object.entries(raw)) {
    const whole = widgetFieldSchema.safeParse(def);
    if (whole.success) {
      out[key] = canonicalField(whole.data);
      continue;
    }
    // One bad field inside a group shouldn't take the rest of the group along.
    const shell = widgetFieldSchema.safeParse({ ...def, fields: undefined });
    if (shell.success && shell.data.type === GROUP_FIELD_TYPE) {
      out[key] = { ...shell.data, fields: readWidgetFields(def.fields) } as WidgetFieldDef;
    }
  }
  return out;
}
