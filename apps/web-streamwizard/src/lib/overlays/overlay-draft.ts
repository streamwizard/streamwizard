import { z } from "zod";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import type { EditorScene } from "@/lib/overlays/scene-version";

/**
 * Only what the editor needs to put a draft on the canvas. The full item
 * schema would turn down a whole draft over one setting that can't be saved
 * yet, and the save checks every item anyway.
 */
const draftItemSchema = z.looseObject({
  id: z.string().min(1),
  type: z.string().min(1),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  config: z.looseObject({}),
});

const overlayDraftSchema = z.object({
  sceneId: z.string(),
  items: z.array(draftItemSchema),
  /** Absent on drafts written before groups existed. */
  groups: z
    .array(
      z.object({ id: z.string(), scene_id: z.string(), parent_group_id: z.string().nullable(), label: z.string() })
    )
    .default([]),
  /** The canvas the items were laid out for. These three are absent on older drafts. */
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  /** The stored version the work was based on. */
  baseVersion: z.string().optional(),
  savedAt: z.string(),
});

/**
 * Unsaved editor state, parked in localStorage so a crash or an accidental
 * reload doesn't take the work with it.
 *
 * Items, groups and the canvas size only. Widget source is fetched fresh and
 * would blow the quota for nothing, and everything else about the scene comes
 * back from the server.
 */
export type OverlayDraft = Omit<z.infer<typeof overlayDraftSchema>, "items"> & { items: OverlayItem[] };

const DRAFT_KEY_PREFIX = "overlay-draft:";

/** localStorage is roughly 5MB per origin; a draft has no business near that. */
const MAX_DRAFT_CHARS = 2_000_000;

function keyFor(sceneId: string) {
  return `${DRAFT_KEY_PREFIX}${sceneId}`;
}

function readOverlayDraftRaw(sceneId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(keyFor(sceneId));
  } catch {
    return null;
  }
}

/** Parses a stored draft, returning null for anything that isn't one. */
export function parseOverlayDraft(raw: string | null, sceneId: string): OverlayDraft | null {
  if (!raw) return null;
  try {
    const parsed = overlayDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.sceneId !== sceneId) return null;
    return parsed.data as unknown as OverlayDraft;
  } catch {
    return null;
  }
}

export function readOverlayDraft(sceneId: string): OverlayDraft | null {
  return parseOverlayDraft(readOverlayDraftRaw(sceneId), sceneId);
}

export function writeOverlayDraft(
  scene: Pick<EditorScene, "id" | "items" | "groups" | "width" | "height" | "version">
) {
  if (typeof window === "undefined") return;

  const payload = JSON.stringify({
    sceneId: scene.id,
    items: scene.items,
    groups: scene.groups ?? [],
    width: scene.width,
    height: scene.height,
    baseVersion: scene.version,
    savedAt: new Date().toISOString(),
  } satisfies OverlayDraft);

  // A scene too big to store is better off with no draft than with a write that
  // throws on every edit and leaves a half-written one behind.
  if (payload.length > MAX_DRAFT_CHARS) {
    clearOverlayDraft(scene.id);
    return;
  }

  try {
    window.localStorage.setItem(keyFor(scene.id), payload);
  } catch {
    clearOverlayDraft(scene.id);
  }
}

export function clearOverlayDraft(sceneId: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(keyFor(sceneId));
  } catch {
    // A browser that won't let us remove it won't let us write it either.
  }
}

/** Whether a draft was written after `serverUpdatedAt`. */
export function isDraftNewerThan(draft: OverlayDraft, serverUpdatedAt: string): boolean {
  const draftAt = Date.parse(draft.savedAt);
  if (!Number.isFinite(draftAt)) return false;

  const serverAt = Date.parse(serverUpdatedAt);
  if (!Number.isFinite(serverAt)) return true;

  return draftAt > serverAt;
}

/** What a scene's draft came down to when its editor opened. */
export interface OpeningDraft {
  /** The draft worth offering, or null when there is none. */
  draft: OverlayDraft | null;
  /** The overlay was saved somewhere else since; restoring the draft replaces that save. */
  savedElsewhere: boolean;
}

/**
 * Decides whether a draft is worth offering for the scene as the server has it.
 *
 * Work based on the stored version always is. When the scene was saved
 * somewhere else since, a draft from before that save is stale: restoring it
 * would undo what was saved. One that was still being worked on after it is
 * offered, with a warning.
 */
export function openingDraftFor(
  draft: OverlayDraft | null,
  scene: Pick<EditorScene, "version" | "updated_at">
): OpeningDraft {
  if (draft && draft.baseVersion === scene.version) return { draft, savedElsewhere: false };
  if (draft && isDraftNewerThan(draft, scene.updated_at)) {
    return { draft, savedElsewhere: draft.baseVersion !== undefined };
  }
  return { draft: null, savedElsewhere: false };
}

/**
 * Reads the draft of each scene an editor opens, once: the editor writes
 * drafts of its own while you work, and must not be offered those. Make a new
 * reader for every editor that opens, or a draft left by the previous visit
 * goes unseen.
 */
export function createOpeningDraftReader() {
  const openings = new Map<string, OpeningDraft>();
  return (scene: Pick<EditorScene, "id" | "version" | "updated_at">): OpeningDraft => {
    let opening = openings.get(scene.id);
    if (!opening) {
      opening = openingDraftFor(readOverlayDraft(scene.id), scene);
      openings.set(scene.id, opening);
    }
    return opening;
  };
}
