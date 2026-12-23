import { z } from "zod";
import type { OverlayItem } from "@repo/ui/components/overlay/types/item";
import { resolveClipFieldParentRefs } from "@/lib/overlays/overlay-items";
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
  /** The items that version held, so a restore can tell what was added elsewhere since. Absent on older drafts. */
  storedItemIds: z.array(z.string()).optional(),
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

/** Kept in sessionStorage, which survives a reload: the key this tab last wrote a scene's draft under. */
const LAST_KEY_PREFIX = "overlay-draft-key:";

/** localStorage is roughly 5MB per origin; a draft has no business near that. */
const MAX_DRAFT_CHARS = 2_000_000;

/**
 * Tabs share localStorage, so each keeps its drafts under keys of its own. Two
 * tabs with the same overlay open can't overwrite or clear each other's work.
 */
const TAB_ID = crypto.randomUUID();

/** Drafts from before tabs had their own are stored under this key as it is. */
const sceneKey = (sceneId: string) => `${DRAFT_KEY_PREFIX}${sceneId}`;
const ownKey = (sceneId: string) => `${sceneKey(sceneId)}:${TAB_ID}`;

/** Runs a storage call. A browser that blocks storage has no drafts, and that is all. */
function withStorage<T>(run: (storage: Pick<Window, "localStorage" | "sessionStorage">) => T, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    return run(window);
  } catch {
    return fallback;
  }
}

/** New items had a `temp-` id until they were saved. Drafts from then get the ids items are stored under now. */
function withStorableIds(items: OverlayItem[]): OverlayItem[] {
  const ids = new Map(items.filter((i) => i.id.startsWith("temp-")).map((i) => [i.id, crypto.randomUUID()]));
  if (ids.size === 0) return items;
  return items.map((item) => ({
    ...item,
    id: ids.get(item.id) ?? item.id,
    config: resolveClipFieldParentRefs(item.config, ids),
  }));
}

/** Parses a stored draft, returning null for anything that isn't one. */
export function parseOverlayDraft(raw: string | null, sceneId: string): OverlayDraft | null {
  if (!raw) return null;
  try {
    const parsed = overlayDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.sceneId !== sceneId) return null;
    const draft = parsed.data as unknown as OverlayDraft;
    return { ...draft, items: withStorableIds(draft.items) };
  } catch {
    return null;
  }
}

/** A draft and the key it is stored under. */
export interface StoredDraft {
  key: string;
  draft: OverlayDraft;
}

/**
 * Every draft of a scene, the one to offer first in front: what this tab wrote,
 * also before a reload, then the newest.
 */
export function readOverlayDrafts(sceneId: string): StoredDraft[] {
  return withStorage(({ localStorage, sessionStorage }) => {
    const drafts: StoredDraft[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || (key !== sceneKey(sceneId) && !key.startsWith(`${sceneKey(sceneId)}:`))) continue;
      const draft = parseOverlayDraft(localStorage.getItem(key), sceneId);
      if (draft) drafts.push({ key, draft });
    }
    const lastKey = sessionStorage.getItem(`${LAST_KEY_PREFIX}${sceneId}`);
    const rank = ({ key }: StoredDraft) => (key === ownKey(sceneId) ? 0 : key === lastKey ? 1 : 2);
    return drafts.sort((a, b) => rank(a) - rank(b) || b.draft.savedAt.localeCompare(a.draft.savedAt));
  }, []);
}

export function writeOverlayDraft(
  scene: Pick<EditorScene, "id" | "items" | "groups" | "width" | "height" | "version">,
  storedItemIds: ReadonlySet<string>
) {
  const payload = JSON.stringify({
    sceneId: scene.id,
    items: scene.items,
    groups: scene.groups ?? [],
    width: scene.width,
    height: scene.height,
    baseVersion: scene.version,
    storedItemIds: [...storedItemIds],
    savedAt: new Date().toISOString(),
  } satisfies OverlayDraft);

  // A scene too big to store is better off with no draft than with a write that
  // throws on every edit and leaves a half-written one behind.
  const written =
    payload.length <= MAX_DRAFT_CHARS &&
    withStorage(({ localStorage, sessionStorage }) => {
      localStorage.setItem(ownKey(scene.id), payload);
      sessionStorage.setItem(`${LAST_KEY_PREFIX}${scene.id}`, ownKey(scene.id));
      return true;
    }, false);
  if (!written) clearOverlayDraft(scene.id);
}

/**
 * A draft's items and groups, plus what was added elsewhere after it was
 * written, like a Workflow player made in the workflow builder. Without those,
 * saving a restored draft would remove them. Groups nothing is in any more are
 * dropped when the scene is loaded.
 */
export function draftWithAdditions(
  { items, groups, storedItemIds }: Pick<OverlayDraft, "items" | "groups" | "storedItemIds">,
  stored: Pick<EditorScene, "items" | "groups">
): Pick<OverlayDraft, "items" | "groups"> {
  if (!storedItemIds) return { items, groups };
  const seen = new Set([...storedItemIds, ...items.map((item) => item.id)]);
  const groupIds = new Set(groups.map((group) => group.id));
  return {
    items: [...items, ...stored.items.filter((item) => !seen.has(item.id))],
    groups: [...groups, ...(stored.groups ?? []).filter((group) => !groupIds.has(group.id))],
  };
}

/** Removes this tab's draft of a scene, or the one under `key`. */
export function clearOverlayDraft(sceneId: string, key = ownKey(sceneId)) {
  withStorage(({ localStorage }) => localStorage.removeItem(key), undefined);
}

/** Whether a draft was written after `serverUpdatedAt`. */
export function isDraftNewerThan(draft: OverlayDraft, serverUpdatedAt: string): boolean {
  const draftAt = Date.parse(draft.savedAt);
  if (!Number.isFinite(draftAt)) return false;

  const serverAt = Date.parse(serverUpdatedAt);
  if (!Number.isFinite(serverAt)) return true;

  return draftAt > serverAt;
}

/** What a scene's drafts came down to when its editor opened. */
export interface OpeningDraft {
  /** The draft to offer, or null when there is none. */
  offered: StoredDraft | null;
  /** The overlay was saved somewhere else since; restoring the draft replaces that save. */
  savedElsewhere: boolean;
}

/**
 * Whether a draft is worth offering for the scene as the server has it.
 *
 * One that knows the version it was based on always is: nothing says its work
 * was ever saved. Older drafts only have a time, from a clock that may be off,
 * and are taken to be stale when the scene was saved after it.
 */
export function isDraftWorthOffering(draft: OverlayDraft, scene: Pick<EditorScene, "updated_at">): boolean {
  return draft.baseVersion !== undefined || isDraftNewerThan(draft, scene.updated_at);
}

/**
 * Reads the drafts of each scene an editor opens, once: the editor writes
 * drafts of its own while you work, and must not be offered those. Make a new
 * reader for every editor that opens, or a draft left by the previous visit
 * goes unseen. When there are more, the others wait for the next time.
 */
export function createOpeningDraftReader() {
  const openings = new Map<string, OpeningDraft>();
  return (scene: Pick<EditorScene, "id" | "version" | "updated_at">): OpeningDraft => {
    let opening = openings.get(scene.id);
    if (!opening) {
      const offered = readOverlayDrafts(scene.id).find(({ draft }) => isDraftWorthOffering(draft, scene)) ?? null;
      const base = offered?.draft.baseVersion;
      opening = { offered, savedElsewhere: base !== undefined && base !== scene.version };
      openings.set(scene.id, opening);
    }
    return opening;
  };
}
