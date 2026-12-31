"use server";

import { guidSchema } from "@repo/schemas/ids";
import { revalidatePath } from "next/cache";
import { reportActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { sameConfig } from "@/lib/overlays/save-diff";
import { track } from "@/lib/tracking/track";
import {
  getWidgetTemplateSummaries,
  getWidgetTemplateById,
} from "@repo/supabase/queries/overlays/templates";
import {
  deleteOverlayWidget,
  incrementWidgetInstalls,
  insertLibraryEntry,
  insertOverlayWidget,
  insertOverlayWidgetInstance,
  overlayWidgetColumns,
  resubmitLibraryEntry,
  selectApprovedLibraryEntries,
  selectApprovedLibraryEntry,
  selectOverlayWidget,
  selectOverlayWidgets,
  selectOverlayWidgetsByIds,
  selectOwnLibraryEntry,
  selectWidgetInstanceByItem,
  updateOverlayWidget,
} from "@repo/supabase/queries/overlays/widgets";
import type { WidgetFieldSchema } from "@repo/ui/overlay";
import type { Database } from "@repo/supabase";
import { tryAuthContext } from "@/lib/auth";
import type { Widget, WidgetTemplate } from "@/types/widgets";
import {
  createWidgetSchema,
  publishWidgetSchema,
  updateWidgetSchema,
  widgetIdsSchema,
  widgetInstanceSchema,
  widgetSnapshotSchema,
} from "@/schemas/widgets";

const ERROR_SCOPE = "actions/widgets";
const NOT_FOUND = "Widget not found";
const SAVED_ELSEWHERE =
  "This widget was saved somewhere else after you opened it, so we didn't save over that. Your changes are still in the editor: copy what you need, then reload to get the other version.";
const NOT_WHAT_YOU_SEE =
  "This widget was saved somewhere else after you opened it, so we didn't submit it. Reload to see that version, then submit again.";

type OverlayWidgetInstance = Omit<
  Database["public"]["Tables"]["overlay_widget_instances"]["Row"],
  "field_values" | "widget_state"
> & { field_values: Record<string, unknown> };

// --- Widget CRUD ---

export async function getWidgets() {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };

  const { data, error } = await selectOverlayWidgets(ctx.supabase, ctx.user.id);
  return { data: data as unknown as Widget[] | null, error: error ? toActionError(error, ERROR_SCOPE, "Couldn't load your widgets. Try again?") : null };
}

export async function getWidget(id: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = guidSchema.safeParse(id);
  if (!parsed.success) return { data: null, error: NOT_FOUND };

  const { data, error } = await selectOverlayWidget(ctx.supabase, parsed.data, ctx.user.id);
  return { data: data as unknown as Widget | null, error: error ? toActionError(error, ERROR_SCOPE, "Couldn't load that widget. Try again?") : null };
}

/** Batch form of getWidget, for warming a whole scene's widgets in one trip. */
export async function getWidgetsByIds(ids: string[]) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = widgetIdsSchema.safeParse(ids);
  if (!parsed.success) return { data: null, error: NOT_FOUND };
  const unique = parsed.data;
  if (unique.length === 0) return { data: [] as Widget[], error: null };

  const { data, error } = await selectOverlayWidgetsByIds(ctx.supabase, ctx.user.id, unique);
  return { data: data as unknown as Widget[] | null, error: error ? toActionError(error, ERROR_SCOPE, "Couldn't load your widgets. Try again?") : null };
}

export async function createWidget(input: {
  name: string;
  description?: string;
  html?: string;
  js?: string;
  extra_css?: string;
  fields?: WidgetFieldSchema;
  tags?: string[];
}) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = createWidgetSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: zodErrorMessage(parsed.error, "Couldn't create that widget") };
  const widget = parsed.data;

  const { data, error } = await insertOverlayWidget(
    ctx.supabase,
    overlayWidgetColumns(
      {
        name: widget.name,
        description: widget.description ?? "",
        html: widget.html ?? "",
        js: widget.js ?? "",
        extra_css: widget.extra_css ?? "",
        fields: (widget.fields ?? {}) as WidgetFieldSchema,
        tags: widget.tags ?? [],
      },
      ctx.user.id,
    ),
  );
  revalidatePath("/dashboard/widget-library");
  if (error) return { data: null, error: toActionError(error, ERROR_SCOPE, "Couldn't create that widget. Try again?") };
  if (data) await track("custom_widget_created", { widget_id: data.id }, ctx.user);
  return { data: data as unknown as Widget | null, error: null };
}

/**
 * Saves a widget. `updates.version` is the version the changes are based on
 * (the row's `updated_at`): when the stored widget is newer, nothing is written.
 * The answer carries the version to base the next save on.
 */
export async function updateWidget(
  id: string,
  updates: Partial<{
    name: string;
    description: string;
    html: string;
    js: string;
    extra_css: string;
    fields: WidgetFieldSchema;
    tags: string[];
    version: string;
  }>,
): Promise<{ error: string | null; version?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const parsed = updateWidgetSchema.safeParse({ id, updates });
  if (!parsed.success) return { error: zodErrorMessage(parsed.error, "Couldn't save that widget") };

  const { version, ...changes } = parsed.data.updates;
  const failed = "Couldn't save that widget. Try again?";
  const { data: saved, error } = await updateOverlayWidget(
    ctx.supabase,
    parsed.data.id,
    ctx.user.id,
    { ...changes, fields: changes.fields as never, updated_at: new Date().toISOString() },
    version,
  );
  if (error) return { error: toActionError(error, ERROR_SCOPE, failed) };
  if (saved) return { error: null, version: saved.updated_at };

  const { data: stored, error: readError } = await selectOverlayWidget(ctx.supabase, parsed.data.id, ctx.user.id);
  // PGRST116 is .single() finding no row: the widget is gone.
  if (readError && readError.code !== "PGRST116") return { error: toActionError(readError, ERROR_SCOPE, failed) };
  if (!stored) return { error: NOT_FOUND };
  // Nothing to write over: this is what a retry looks like when the first try
  // did arrive and only its answer got lost.
  const isStored = Object.entries(changes).every(([column, value]) => sameConfig(stored[column as keyof typeof stored], value));
  return isStored ? { error: null, version: stored.updated_at } : { error: SAVED_ELSEWHERE };
}

export async function deleteWidget(id: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const parsed = guidSchema.safeParse(id);
  if (!parsed.success) return { error: NOT_FOUND };

  const { error } = await deleteOverlayWidget(ctx.supabase, parsed.data, ctx.user.id);
  revalidatePath("/dashboard/widget-library");
  return { error: error ? toActionError(error, ERROR_SCOPE, "Couldn't delete that widget. Try again?") : null };
}

// --- Overlay Widget Instances ---

export async function getOrCreateWidgetInstance(overlayItemId: string, widgetId: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = widgetInstanceSchema.safeParse({ overlayItemId, widgetId });
  if (!parsed.success) return { data: null, error: NOT_FOUND };

  const { data: existing } = await selectWidgetInstanceByItem(ctx.supabase, parsed.data.overlayItemId, ctx.user.id);
  if (existing) return { data: existing as OverlayWidgetInstance, error: null };

  const { data, error } = await insertOverlayWidgetInstance(ctx.supabase, {
    overlay_item_id: parsed.data.overlayItemId,
    widget_id: parsed.data.widgetId,
    user_id: ctx.user.id,
    field_values: {},
  });
  return { data: data as unknown as OverlayWidgetInstance | null, error: error ? toActionError(error, ERROR_SCOPE, "Couldn't set up that widget. Try again?") : null };
}

// --- Library ---

export async function getApprovedLibraryEntries() {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };

  const { data, error } = await selectApprovedLibraryEntries(ctx.supabase);
  return { data, error: error ? toActionError(error, ERROR_SCOPE, "Couldn't load the widget library. Try again?") : null };
}

/** `input.version` as in `updateWidget`: when the stored widget is another one, nothing is submitted. */
export async function publishWidgetToLibrary(
  widgetId: string,
  input: { title: string; description: string; tags: string[]; version?: string },
) {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const parsed = publishWidgetSchema.safeParse({ widgetId, ...input });
  if (!parsed.success) return { error: zodErrorMessage(parsed.error, "Couldn't publish that widget") };
  const listing = parsed.data;

  // RLS refuses someone else's widget too; this gives the clear answer.
  const { data: owned } = await selectOverlayWidget(ctx.supabase, listing.widgetId, ctx.user.id);
  if (!owned) return { error: NOT_FOUND };
  // The database submits the stored widget, and the author means the one they see.
  if (listing.version && owned.updated_at !== listing.version) return { error: NOT_WHAT_YOU_SEE };

  const failed = "Couldn't publish that widget. Try again?";
  const { data: entry, error: entryError } = await selectOwnLibraryEntry(ctx.supabase, listing.widgetId, ctx.user.id);
  if (entryError) return { error: toActionError(entryError, ERROR_SCOPE, failed) };

  // A widget has one entry in the library, so publishing it again updates that one.
  const { title, description, tags } = listing;
  const { error } = entry
    ? await resubmitLibraryEntry(ctx.supabase, entry.id, { title, description, tags })
    : await insertLibraryEntry(ctx.supabase, { widget_id: listing.widgetId, user_id: ctx.user.id, title, description, tags });
  if (error) return { error: toActionError(error, ERROR_SCOPE, failed) };
  await track("custom_widget_published", { widget_id: listing.widgetId }, ctx.user);
  return { error: null };
}

/**
 * Widget templates, shown as the library's Starters tab. Source (html/js/css/fields) is deliberately left
 * out — installing copies it server-side, so the client never needs it.
 */
export async function getWidgetTemplates() {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };

  const { data, error } = await getWidgetTemplateSummaries(ctx.supabase);
  if (error) {
    return { data: null, error: toActionError(error, ERROR_SCOPE, "Couldn't load the widget templates. Try again?") };
  }

  return {
    data: (data ?? []).map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      description: s.description,
      tags: s.tags,
    })) satisfies WidgetTemplate[],
    error: null,
  };
}

/** Copy a widget template into an `overlay_widgets` row the user owns and can edit. */
export async function installWidgetTemplate(templateId: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = guidSchema.safeParse(templateId);
  if (!parsed.success) return { data: null, error: "Widget template not found" };

  const { data: widgetTemplate, error: templateError } = await getWidgetTemplateById(ctx.supabase, parsed.data);
  if (templateError) {
    return { data: null, error: toActionError(templateError, ERROR_SCOPE, "Couldn't install that widget. Try again?") };
  }
  if (!widgetTemplate) return { data: null, error: "Widget template not found" };

  const { data: installed, error: installError } = await insertOverlayWidget(
    ctx.supabase,
    overlayWidgetColumns(widgetTemplate, ctx.user.id),
  );

  if (installError) {
    return { data: null, error: toActionError(installError, ERROR_SCOPE, "Couldn't install that widget. Try again?") };
  }

  if (installed) {
    await track("custom_widget_installed", { widget_id: installed.id, install_source: "starter" }, ctx.user);
  }
  return { data: installed as unknown as Widget, error: null };
}

export async function installWidgetFromLibrary(rawEntryId: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = guidSchema.safeParse(rawEntryId);
  if (!parsed.success) return { data: null, error: "Entry not found" };
  const entryId = parsed.data;

  const { data: entry, error: entryError } = await selectApprovedLibraryEntry(ctx.supabase, entryId);

  if (entryError || !entry) {
    // PGRST116 is .single() finding no row: an unknown or unapproved entry.
    if (entryError && entryError.code !== "PGRST116") reportActionError(entryError, ERROR_SCOPE);
    return { data: null, error: "Entry not found" };
  }

  const source = widgetSnapshotSchema.safeParse(entry.source);
  if (!source.success) {
    reportActionError(source.error, ERROR_SCOPE, { entryId });
    return { data: null, error: "Couldn't install that widget. Try again?" };
  }

  const { data: forked, error: forkError } = await insertOverlayWidget(
    ctx.supabase,
    overlayWidgetColumns(source.data, ctx.user.id),
  );

  if (forkError) {
    return { data: null, error: toActionError(forkError, ERROR_SCOPE, "Couldn't install that widget. Try again?") };
  }

  await incrementWidgetInstalls(ctx.supabase, entryId);
  if (forked) {
    await track("custom_widget_installed", { widget_id: forked.id, install_source: "library" }, ctx.user);
  }

  revalidatePath("/dashboard/widget-library");
  return { data: forked as unknown as Widget, error: null };
}
