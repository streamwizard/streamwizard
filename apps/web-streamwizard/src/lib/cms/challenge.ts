import {
  CHALLENGE_BLOCKS,
  CHALLENGE_LINK_HOSTS,
  CHALLENGES_REPO,
  challengeFromDoc,
  hasChallengeBlock,
  parseChallengeFields,
  type ChallengeLinkKind,
  type ChallengeLoader,
} from "@repo/cms";

// Pure: what the challenge page and cards show about a challenge. Cards read
// the published challenge column. The page reads the body's download block
// (the source of the column), and falls back to the column for a body that
// has none yet. Commands, settings and the quick start are blocks in the
// body, rendered where the author put them (see challenge-block.tsx).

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

export interface ChallengeSummary {
  releaseSlug: string;
  loader: ChallengeLoader;
  /** "" when not set. */
  minecraftVersion: string;
}

export interface ChallengeView extends ChallengeSummary {
  links: { kind: ChallengeLinkKind; label: string; url: string }[];
}

export function toChallengeSummary(raw: unknown): ChallengeSummary | null {
  const fields = parseChallengeFields(raw);
  if (!fields) return null;
  return { releaseSlug: fields.release_slug, loader: fields.loader, minecraftVersion: fields.minecraft_version };
}

/** The page's challenge data: from the body's download block, else from the stored column. */
export function toChallengeView(raw: unknown, body: unknown): ChallengeView | null {
  const fields = hasChallengeBlock(body, CHALLENGE_BLOCKS.download) ? challengeFromDoc(body) : parseChallengeFields(raw);
  if (!fields) return null;
  return {
    releaseSlug: fields.release_slug,
    loader: fields.loader,
    minecraftVersion: fields.minecraft_version,
    links: (Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[]).flatMap((kind) => {
      const url = fields.links[kind];
      return url ? [{ kind, label: PLATFORM_LABELS[kind], url }] : [];
    }),
  };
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
