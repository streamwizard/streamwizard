import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** Per source file (html, js, css) of a custom widget. */
export const MAX_WIDGET_SOURCE_CHARS = 500_000;

const MAX_WIDGET_FIELDS = 200;
const MAX_WIDGET_TAGS = 20;

const widgetName = z.string().trim().min(1, "Give the widget a name").max(200, "Keep the name under 200 characters");
const widgetDescription = z.string().max(2000, "Keep the description under 2000 characters");
const widgetSource = z.string().max(MAX_WIDGET_SOURCE_CHARS, "That source file is too long");
const widgetTags = z.array(z.string().max(50)).max(MAX_WIDGET_TAGS, `Use at most ${MAX_WIDGET_TAGS} tags`);

const isWithinFieldLimit = (fields: Record<string, unknown>) => Object.keys(fields).length <= MAX_WIDGET_FIELDS;
const FIELD_LIMIT_MESSAGE = `Use at most ${MAX_WIDGET_FIELDS} fields`;

/** What React can show as text. An object there breaks the whole panel. */
const fieldLabel = z.union([z.string(), z.number(), z.boolean()], "Write the label as text").nullish();

/** An array of { value, label }, or the shorthand { value: label }. An empty value can't be selected. */
const dropdownOptions = z.union([
  z.array(z.looseObject({ value: z.union([z.string().min(1), z.number(), z.boolean()]), label: fieldLabel })),
  z.record(z.string().min(1), fieldLabel),
]);
const OPTIONS_MESSAGE = "Give every dropdown option a value (it can't be empty) and a text label";

/**
 * One field definition (WidgetFieldDef). Refuses only what the inspector can't
 * draw; unknown types and extra keys stay, since authors may use their own.
 */
export const widgetFieldSchema = z
  .looseObject(
    {
      type: z.string("Write the type as text, like \"text\" or \"dropdown\"").optional(),
      label: fieldLabel,
      options: z.unknown().optional(),
      get fields() {
        return z.record(z.string().max(100), widgetFieldSchema, "Write the fields of a group as an object").nullish();
      },
    },
    "Describe the field with an object, like { \"type\": \"text\" }",
  )
  .superRefine((def, ctx) => {
    if (def.type !== "dropdown" || !def.options) return;
    if (dropdownOptions.safeParse(def.options).success) return;
    ctx.addIssue({ code: "custom", path: ["options"], message: OPTIONS_MESSAGE });
  });

/** The editor's field definitions (WidgetFieldSchema), as an author saves them. */
export const widgetFieldsSchema = z
  .record(z.string().max(100), widgetFieldSchema, "Write the fields as an object: { \"myField\": { \"type\": \"text\" } }")
  .refine(isWithinFieldLimit, FIELD_LIMIT_MESSAGE);

const widgetSourceShape = {
  description: widgetDescription,
  html: widgetSource,
  js: widgetSource,
  extra_css: widgetSource,
  fields: widgetFieldsSchema,
  tags: widgetTags,
};

export const createWidgetSchema = z.object({ name: widgetName, ...widgetSourceShape }).partial().required({ name: true });

/**
 * The source snapshot stored on a library entry, read back on install. Its
 * fields are only bounded: the editor reads stored definitions one by one.
 */
export const widgetSnapshotSchema = z.object({
  name: widgetName,
  ...widgetSourceShape,
  fields: z.record(z.string().max(100), z.unknown()).refine(isWithinFieldLimit, FIELD_LIMIT_MESSAGE),
});

/**
 * `version` is the widget's `updated_at` when the editor loaded or last saved
 * it. A tab from before it existed sends none, and saves without the check.
 */
export const updateWidgetSchema = z.object({
  id: guidSchema,
  updates: z.object({ name: widgetName, ...widgetSourceShape, version: z.string().max(64) }).partial(),
});

/** Ids read out of overlay item configs; anything that isn't a uuid can't match a row and is dropped. */
export const widgetIdsSchema = z
  .array(z.string().max(100))
  .max(500)
  .transform((ids) => [...new Set(ids)].filter((id) => guidSchema.safeParse(id).success));

export const widgetInstanceSchema = z.object({ overlayItemId: guidSchema, widgetId: guidSchema });

/** `version` as in `updateWidgetSchema`: the widget the author is looking at. */
export const publishWidgetSchema = z.object({
  widgetId: guidSchema,
  title: z.string().trim().min(1, "Give the listing a title").max(200, "Keep the title under 200 characters"),
  description: widgetDescription,
  tags: widgetTags,
  version: z.string().max(64).optional(),
});
