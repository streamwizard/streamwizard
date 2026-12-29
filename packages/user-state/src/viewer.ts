import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";
import type { ViewerStateUpdatePayload } from "@repo/types/overlay-ws";
import {
  applyViewerStateOp,
  selectViewerStateDefinition,
  topViewerStates,
  type TopViewerRow,
  type ViewerStateDefinitionRow,
  type ViewerStateOpResult,
} from "@repo/supabase/queries/users/viewer-states";
import type { WriteOptions } from "./service";

type DBClient = SupabaseClient<Database>;

/**
 * The one mutation path for viewer values, like createUserStateService for
 * channel values: every write goes through apply_viewer_state_op (atomic,
 * checks the key's type, once per op id) and is then pushed to the streamer's
 * room as `streamwizard.viewer_state`. Needs a service-role client.
 */

export type ViewerStateBroadcast = (userId: string, payload: ViewerStateUpdatePayload) => void | Promise<void>;

export interface ViewerRef {
  id: string;
  /** Display name for leaderboards; null keeps the one already saved. */
  name: string | null;
}

export interface ViewerValue {
  value: unknown;
  exists: boolean;
}

export function createViewerStateService({ client, broadcast }: { client: DBClient; broadcast?: ViewerStateBroadcast }) {
  function toPayload(row: ViewerStateOpResult): ViewerStateUpdatePayload {
    return {
      key: row.key,
      viewerId: row.viewer_id,
      viewerName: row.viewer_name,
      value: row.value ?? null,
      exists: row.exists,
      updatedAt: row.updated_at,
    };
  }

  function push(userId: string, payload: ViewerStateUpdatePayload): void {
    if (!broadcast) return;
    // Best effort, as for channel values: the row is the source of truth.
    void Promise.resolve()
      .then(() => broadcast(userId, payload))
      .catch((error) => {
        console.warn("[viewer-state] broadcast failed", { userId, key: payload.key, error });
      });
  }

  async function mutate(
    userId: string,
    key: string,
    viewer: ViewerRef,
    op: "set" | "increment" | "toggle" | "delete",
    value: unknown,
    options: WriteOptions,
  ): Promise<ViewerValue> {
    const row = await applyViewerStateOp(client, { userId, key, viewerId: viewer.id, viewerName: viewer.name, op, value, opId: options.opId });
    push(userId, toPayload(row));
    return { value: row.value ?? null, exists: row.exists };
  }

  return {
    definition(userId: string, key: string): Promise<ViewerStateDefinitionRow | null> {
      return selectViewerStateDefinition(client, userId, key);
    },

    /** A viewer without a row reads the key's default, with `exists: false`. */
    async get(userId: string, key: string, viewerId: string): Promise<ViewerValue> {
      const row = await applyViewerStateOp(client, { userId, key, viewerId, op: "get" });
      return { value: row.value ?? null, exists: row.exists };
    },

    set(userId: string, key: string, viewer: ViewerRef, value: unknown, options: WriteOptions = {}): Promise<ViewerValue> {
      return mutate(userId, key, viewer, "set", value, options);
    },

    increment(userId: string, key: string, viewer: ViewerRef, delta: number, options: WriteOptions = {}): Promise<ViewerValue> {
      return mutate(userId, key, viewer, "increment", delta, options);
    },

    /** Yes becomes No and back; a viewer without a row starts from the key's default. */
    toggle(userId: string, key: string, viewer: ViewerRef, options: WriteOptions = {}): Promise<ViewerValue> {
      return mutate(userId, key, viewer, "toggle", undefined, options);
    },

    delete(userId: string, key: string, viewerId: string, options: WriteOptions = {}): Promise<ViewerValue> {
      return mutate(userId, key, { id: viewerId, name: null }, "delete", undefined, options);
    },

    top(userId: string, key: string, limit: number): Promise<TopViewerRow[]> {
      return topViewerStates(client, userId, key, limit);
    },
  };
}

export type ViewerStateService = ReturnType<typeof createViewerStateService>;
