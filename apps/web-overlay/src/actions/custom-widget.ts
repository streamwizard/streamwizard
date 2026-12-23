"use server";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { selectOverlayWidgetRuntime, selectWidgetInstanceFieldValues } from "@repo/supabase/queries/overlays/widgets";
import type { WidgetFieldSchema } from "@repo/ui/overlay";
import { isUuid, resolveOverlayItem } from "@/lib/overlay-item-auth";
import { overlayTokenSchema } from "@/schemas/overlay-token";
import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

interface CustomWidgetData {
  html: string;
  js: string;
  extra_css: string;
  fields: WidgetFieldSchema;
  field_values: Record<string, unknown>;
}

type LoadCustomWidgetResult =
  | { data: CustomWidgetData; error: null }
  /** `retry` when the lookup failed, so asking again can help; not set when there is no such widget. */
  | { data: null; error: string; retry?: true };

const NOT_FOUND: LoadCustomWidgetResult = { data: null, error: "Widget not found" };
const LOAD_FAILED: LoadCustomWidgetResult = { data: null, error: "Couldn't load this widget.", retry: true };

/** A widget's own fields; more than this many is not a config the editor wrote. */
const MAX_FIELD_VALUES = 200;

const loadCustomWidgetInputSchema = z.object({
  subscriberToken: overlayTokenSchema,
  overlayItemId: guidSchema,
  fieldValues: z
    .record(z.string().max(128), z.unknown())
    .refine((values) => Object.keys(values).length <= MAX_FIELD_VALUES)
    .optional(),
});

/**
 * `fieldValues` comes from the overlay item's config, which the scene payload
 * already carries. The instance row is only queried for items saved before
 * field values moved into the config.
 *
 * The owner, widget and instance come from the item behind the overlay's own
 * credential (subscriber_token + item id), never from the caller: this runs on
 * the service role, and taking an owner id as an argument let anyone read any
 * streamer's widget code.
 */
export async function loadCustomWidgetData(
  subscriberToken: string,
  overlayItemId: string,
  fieldValues?: Record<string, unknown>
): Promise<LoadCustomWidgetResult> {
  const parsed = loadCustomWidgetInputSchema.safeParse({ subscriberToken, overlayItemId, fieldValues });
  if (!parsed.success) return NOT_FOUND;

  try {
    return await loadWidget(parsed.data.subscriberToken, parsed.data.overlayItemId, parsed.data.fieldValues);
  } catch (err) {
    reportError(err, "custom-widget.load");
    return LOAD_FAILED;
  }
}

async function loadWidget(
  subscriberToken: string,
  overlayItemId: string,
  fieldValues: Record<string, unknown> | undefined
): Promise<LoadCustomWidgetResult> {
  const item = await resolveOverlayItem(subscriberToken, overlayItemId);
  const config = (item?.type === "custom_widget" ? item.config : null) as
    | { widget_id?: unknown; instance_id?: unknown }
    | null;
  if (!item || !config || !isUuid(config.widget_id)) return NOT_FOUND;

  const widgetId = config.widget_id;
  const ownerUserId = item.userId;
  const instanceId = isUuid(config.instance_id) ? config.instance_id : undefined;
  const needsInstance = fieldValues === undefined && Boolean(instanceId);
  const [{ data: widget, error: wErr }, { data: instance, error: iErr }] = await Promise.all([
    selectOverlayWidgetRuntime(supabaseAdmin, widgetId, ownerUserId),
    needsInstance
      ? selectWidgetInstanceFieldValues(supabaseAdmin, instanceId!, ownerUserId)
      : Promise.resolve({ data: null, error: null }),
  ]);

  // PGRST116 = .single() matched no rows — a missing/deleted widget or
  // instance is a config state. Any other error is a failed read; the caller
  // reports it.
  if (wErr && wErr.code !== "PGRST116") throw wErr;
  if (iErr && iErr.code !== "PGRST116") throw iErr;
  if (!widget) return NOT_FOUND;

  return {
    data: {
      html: widget.html,
      js: widget.js,
      extra_css: widget.extra_css,
      fields: (widget.fields ?? {}) as unknown as WidgetFieldSchema,
      field_values:
        fieldValues ??
        (((instance as { field_values: unknown } | null)?.field_values ?? {}) as Record<string, unknown>),
    },
    error: null,
  };
}
