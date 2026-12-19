// The extra fields of a Minecraft challenge, stored as one jsonb value in
// cms_content.challenge (and copied to cms_content_published.challenge).
// web-admin validates them before saving; the public site reads them back
// through parseChallengeFields, which drops anything it doesn't recognise
// instead of failing the page.

import { type Embed, isEmbedProvider, isValidEmbedId } from "./embed";
import { isValidSlug } from "./slug";

export const CHALLENGE_LOADERS = ["paper", "fabric"] as const;
export type ChallengeLoader = (typeof CHALLENGE_LOADERS)[number];

export const CHALLENGE_LINK_HOSTS = {
  modrinth: "modrinth.com",
  hangar: "hangar.papermc.io",
  curseforge: "curseforge.com",
} as const;
export type ChallengeLinkKind = keyof typeof CHALLENGE_LINK_HOSTS;

export const MAX_GALLERY_IMAGES = 12;
export const MAX_INSTALL_NOTES_LENGTH = 1000;
export const MAX_CHALLENGE_COMMANDS = 40;
export const MAX_CHALLENGE_SETTINGS = 120;
/** Longest command, setting name, category, default or config key. */
export const MAX_CHALLENGE_TOKEN_LENGTH = 120;
/** Longest description of a command or setting. */
export const MAX_CHALLENGE_TEXT_LENGTH = 400;

/** One row of the README's Commands table. Text may hold `inline code`. */
export interface ChallengeCommand {
  /** e.g. "/challenge skip [letter]". */
  command: string;
  description: string;
}

/** One row of a README Settings table. Text may hold `inline code`. */
export interface ChallengeSetting {
  /** The `/challenge set` category, e.g. "round". */
  category: string;
  /** e.g. "play-seconds". */
  name: string;
  /** e.g. "60", or "`A` to `Z` without K". */
  default: string;
  description: string;
  /** The key in config.yml, e.g. "harder.play-seconds-step". Empty when the README has none. */
  config_key: string;
}

/** The GitHub repository every challenge is released from. */
export const CHALLENGES_REPO = "streamwizard/minecraft-challenges";

export interface ChallengeFields {
  /** The challenge's folder name in the repo: its releases are tagged `<release_slug>/v<version>`. */
  release_slug: string;
  loader: ChallengeLoader;
  /** e.g. "26.4.1". */
  minecraft_version: string;
  links: Partial<Record<ChallengeLinkKind, string>>;
  video: Embed | null;
  gallery: { asset_id: string }[];
  /** Plain text shown under the short install line. Blank lines split paragraphs. */
  install_notes: string;
  /** From the README (web-admin imports it), in README order. */
  commands: ChallengeCommand[];
  settings: ChallengeSetting[];
}

export const EMPTY_CHALLENGE_FIELDS: ChallengeFields = {
  release_slug: "",
  loader: "paper",
  minecraft_version: "",
  links: {},
  video: null,
  gallery: [],
  install_notes: "",
  commands: [],
  settings: [],
};

const MINECRAFT_VERSION = /^\d{1,3}(?:\.\d{1,3}){1,2}(?:[-+.][0-9A-Za-z.-]{1,20})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isChallengeLoader(value: unknown): value is ChallengeLoader {
  return typeof value === "string" && (CHALLENGE_LOADERS as readonly string[]).includes(value);
}

export function isValidMinecraftVersion(value: string): boolean {
  return MINECRAFT_VERSION.test(value);
}

/** True when `raw` is an https URL on the platform's site (or a subdomain of it). */
export function isChallengeLink(kind: ChallengeLinkKind, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = CHALLENGE_LINK_HOSTS[kind];
  return url.protocol === "https:" && (url.hostname === host || url.hostname.endsWith(`.${host}`));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseVideo(value: unknown): Embed | null {
  if (!isRecord(value)) return null;
  const { provider, id } = value;
  return isEmbedProvider(provider) && typeof id === "string" && isValidEmbedId(provider, id) ? { provider, id } : null;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text && text.length <= max ? text : null;
}

export function parseChallengeCommands(value: unknown): ChallengeCommand[] {
  if (!Array.isArray(value)) return [];
  const commands: ChallengeCommand[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const command = cleanText(item.command, MAX_CHALLENGE_TOKEN_LENGTH);
    const description = cleanText(item.description, MAX_CHALLENGE_TEXT_LENGTH) ?? "";
    if (command?.startsWith("/")) commands.push({ command, description });
  }
  return commands.slice(0, MAX_CHALLENGE_COMMANDS);
}

export function parseChallengeSettings(value: unknown): ChallengeSetting[] {
  if (!Array.isArray(value)) return [];
  const settings: ChallengeSetting[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const category = cleanText(item.category, MAX_CHALLENGE_TOKEN_LENGTH);
    const name = cleanText(item.name, MAX_CHALLENGE_TOKEN_LENGTH);
    if (!category || !name) continue;
    settings.push({
      category,
      name,
      default: cleanText(item.default, MAX_CHALLENGE_TOKEN_LENGTH) ?? "",
      description: cleanText(item.description, MAX_CHALLENGE_TEXT_LENGTH) ?? "",
      config_key: cleanText(item.config_key, MAX_CHALLENGE_TOKEN_LENGTH) ?? "",
    });
  }
  return settings.slice(0, MAX_CHALLENGE_SETTINGS);
}

/** Challenge fields from the database, or null when there are none. Invalid parts are dropped. */
export function parseChallengeFields(value: unknown): ChallengeFields | null {
  if (!isRecord(value)) return null;
  const links: ChallengeFields["links"] = {};
  if (isRecord(value.links)) {
    for (const kind of Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[]) {
      const link = value.links[kind];
      if (typeof link === "string" && isChallengeLink(kind, link)) links[kind] = link;
    }
  }
  const gallery = Array.isArray(value.gallery)
    ? value.gallery
        .filter(
          (item): item is { asset_id: string } =>
            isRecord(item) && typeof item.asset_id === "string" && UUID.test(item.asset_id),
        )
        .slice(0, MAX_GALLERY_IMAGES)
        .map((item) => ({ asset_id: item.asset_id }))
    : [];
  return {
    release_slug: typeof value.release_slug === "string" && isValidSlug(value.release_slug) ? value.release_slug : "",
    loader: isChallengeLoader(value.loader) ? value.loader : "paper",
    minecraft_version:
      typeof value.minecraft_version === "string" && isValidMinecraftVersion(value.minecraft_version)
        ? value.minecraft_version
        : "",
    links,
    video: parseVideo(value.video),
    gallery,
    install_notes:
      typeof value.install_notes === "string" ? value.install_notes.slice(0, MAX_INSTALL_NOTES_LENGTH) : "",
    commands: parseChallengeCommands(value.commands),
    settings: parseChallengeSettings(value.settings),
  };
}

/** The tag prefix of a challenge's releases: `random-letter-blocks/v`. */
export function challengeTagPrefix(releaseSlug: string): string {
  return `${releaseSlug}/v`;
}

/** The challenge's releases on GitHub, filtered to its tags. */
export function challengeReleasesUrl(releaseSlug: string): string {
  return `https://github.com/${CHALLENGES_REPO}/releases?q=${encodeURIComponent(releaseSlug)}&expanded=true`;
}

/** Where a challenge lives in the repo: Paper plugins under plugins/, Fabric mods under mods/. */
export function challengeRepoFolder(loader: ChallengeLoader, releaseSlug: string): string {
  return `${loader === "fabric" ? "mods" : "plugins"}/${releaseSlug}`;
}

/** The README on main, as raw Markdown (what web-admin imports commands and settings from). */
export function challengeReadmeRawUrl(loader: ChallengeLoader, releaseSlug: string): string {
  return `https://raw.githubusercontent.com/${CHALLENGES_REPO}/main/${challengeRepoFolder(loader, releaseSlug)}/README.md`;
}

/** The challenge's folder on GitHub, for people. */
export function challengeSourceUrl(loader: ChallengeLoader, releaseSlug: string): string {
  return `https://github.com/${CHALLENGES_REPO}/tree/main/${challengeRepoFolder(loader, releaseSlug)}`;
}
