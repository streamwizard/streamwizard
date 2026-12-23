import type { Database } from "@repo/supabase/types/supabase";

/** Supabase overlay scene (OVERLAY_SCENE_PLAYBACK_COLUMNS) / item rows (do not export from `"use server"` files — Turbopack action bridge). */
export type OverlaySceneRow = Omit<Database["public"]["Tables"]["overlay_scenes"]["Row"], "is_favourite">;
export type OverlayItemRow = Database["public"]["Tables"]["overlay_items"]["Row"];
