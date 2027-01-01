import type { Database } from "@repo/supabase";
import type { ClipFolderRow } from "@/lib/clips/clip-folders";

/** A clip as the clip functions in the database give it: only ones that are on Twitch, without what the sync keeps about that. */
export type ClipWithFolders = Omit<Database["public"]["Tables"]["clips"]["Row"], "gone_from_twitch" | "twitch_checked_at"> & {
  folders: ClipFolderRow[];
};
