import {
  CHALLENGE_LINK_HOSTS,
  CHALLENGES_REPO,
  parseChallengeFields,
  type ChallengeCommand,
  type ChallengeLinkKind,
  type ChallengeLoader,
  type Embed,
} from "@repo/cms";
import { groupSettings, type SettingGroup } from "@/lib/minecraft/commands";
import type { AssetRecord } from "./images";

// Pure: the challenge jsonb of a published row (or a draft) turned into what
// the challenge page and cards render. Gallery images come from the row's
// assets map, which cms_publish fills like it does for covers; an image that
// isn't in it (deleted, not ready) is skipped.

export const LOADER_LABELS: Record<ChallengeLoader, string> = {
  paper: "Paper plugin",
  fabric: "Fabric mod",
};

/** In the order the download panel shows them. */
export const PLATFORM_LABELS: Record<ChallengeLinkKind, string> = {
  modrinth: "Modrinth",
  hangar: "Hangar",
  curseforge: "CurseForge",
};

export interface ChallengeImage {
  src: string;
  width: number | null;
  height: number | null;
  alt: string;
}

export interface ChallengeSummary {
  releaseSlug: string;
  loader: ChallengeLoader;
  /** "" when not set. */
  minecraftVersion: string;
}

export interface ChallengeView extends ChallengeSummary {
  links: { kind: ChallengeLinkKind; label: string; url: string }[];
  video: Embed | null;
  gallery: ChallengeImage[];
  /** The install notes split on blank lines. */
  installNotes: string[];
  /** From the README, in its order. */
  commands: ChallengeCommand[];
  /** From the README, grouped by category in its order. */
  settings: SettingGroup[];
}

/** An asset as the published map or the preview lookup has it. Preview assets carry no alt text. */
export type ChallengeAsset = AssetRecord & { alt?: string | null; decorative?: boolean };

/** Text split into paragraphs on blank lines. Single line breaks stay inside a paragraph. */
export function paragraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function toChallengeSummary(raw: unknown): ChallengeSummary | null {
  const fields = parseChallengeFields(raw);
  if (!fields) return null;
  return { releaseSlug: fields.release_slug, loader: fields.loader, minecraftVersion: fields.minecraft_version };
}

export function toChallengeView(
  raw: unknown,
  assets: Map<string, ChallengeAsset>,
  imageUrl: (key: string) => string,
): ChallengeView | null {
  const fields = parseChallengeFields(raw);
  if (!fields) return null;
  return {
    releaseSlug: fields.release_slug,
    loader: fields.loader,
    minecraftVersion: fields.minecraft_version,
    links: (Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[]).flatMap((kind) => {
      const url = fields.links[kind];
      return url ? [{ kind, label: PLATFORM_LABELS[kind], url }] : [];
    }),
    video: fields.video,
    gallery: fields.gallery.flatMap(({ asset_id }) => {
      const asset = assets.get(asset_id);
      if (!asset) return [];
      return [
        {
          src: imageUrl(asset.key),
          width: asset.width,
          height: asset.height,
          alt: asset.decorative ? "" : (asset.alt ?? ""),
        },
      ];
    }),
    installNotes: paragraphs(fields.install_notes),
    commands: fields.commands,
    settings: groupSettings(fields.settings),
  };
}

/** Every asset id a challenge's gallery points at, for the draft preview's lookup. */
export function challengeAssetIds(raw: unknown): string[] {
  return parseChallengeFields(raw)?.gallery.map((item) => item.asset_id) ?? [];
}

/** "48 KB", "1.2 MB". Jars are small, so no GB. */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** Where to look for a release on GitHub when this challenge has none to offer yet. */
export const CHALLENGES_REPO_URL = `https://github.com/${CHALLENGES_REPO}`;
