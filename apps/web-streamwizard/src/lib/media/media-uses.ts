import type { AssetUseRow } from "@repo/supabase/queries/assets/uses";
import { discordServerPath } from "@/lib/discord/pages";
import type { MediaUse, UserAsset } from "@/types/media";

/** What the page shows of a place the database found. Null for one it doesn't know how to show. */
export function toMediaUse({ kind, id, name, guild_id, server_name, asset_ids }: AssetUseRow): MediaUse | null {
  const inServer = (segment: string) => discordServerPath(guild_id ?? "", segment);
  const own = name ?? "";
  switch (kind) {
    case "overlay":
      return { kind, name: own, href: `/dashboard/overlays/${id}/edit`, assetIds: asset_ids };
    case "widget":
      return { kind, name: own, href: `/dashboard/widgets/${id}`, assetIds: asset_ids };
    case "workflow":
      return { kind, name: own, href: `/dashboard/workflows/${id}`, assetIds: asset_ids };
    case "discord_message":
      return { kind: "discord", name: `${own} in ${server_name}`, href: inServer(`messages/${id}`), assetIds: asset_ids };
    case "discord_welcome":
      return { kind: "discord", name: `Welcome message in ${server_name}`, href: inServer("welcome/message"), assetIds: asset_ids };
    case "discord_leave":
      return { kind: "discord", name: `Leave message in ${server_name}`, href: inServer("welcome/leave"), assetIds: asset_ids };
    case "discord_boost":
      return { kind: "discord", name: `Boost message in ${server_name}`, href: inServer("boost"), assetIds: asset_ids };
    case "discord_birthday":
      return { kind: "discord", name: `Birthday message in ${server_name}`, href: inServer("birthdays"), assetIds: asset_ids };
    case "discord_tickets":
      return { kind: "discord", name: `Tickets in ${server_name}`, href: inServer("tickets"), assetIds: asset_ids };
    default:
      return null;
  }
}

/** Answers for parts of a selection, as one: a place that uses files of two parts is still one place. */
export function mergeUses(parts: MediaUse[][]): MediaUse[] {
  const places = new Map<string, MediaUse>();
  for (const use of parts.flat()) {
    const known = places.get(use.href);
    places.set(use.href, known ? { ...known, assetIds: [...known.assetIds, ...use.assetIds] } : use);
  }
  return [...places.values()];
}

/** Which of the selected files a place uses: "logo.png and 2 more". */
export function usedFiles(use: MediaUse, files: UserAsset[]): string {
  const ids = new Set(use.assetIds);
  const [first, ...more] = files.filter((file) => ids.has(file.id));
  if (!first) return "";
  return more.length === 0 ? first.file_name : `${first.file_name} and ${more.length} more`;
}
