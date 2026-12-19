import type { z } from "zod";
import {
  EMPTY_CHALLENGE_FIELDS,
  parseChallengeFields,
  parseEmbedUrl,
  type ChallengeFields,
  type ChallengeReadme,
  type ChallengeSetting,
  type Embed,
} from "@repo/cms";

// A challenge's extra fields on the editor's draft. Pure: the editor, the save
// action and the publish checks all go through these.
//
// An empty release slug follows the post's slug. The save stores the slug it
// resolves to (the public page needs a real one), and loading treats a stored
// release slug equal to the post's slug as "following" again, so a challenge
// whose slug changed before its first release doesn't keep the old one.

/** The release slug a challenge actually uses. */
export function releaseSlugFor(fields: ChallengeFields, postSlug: string): string {
  return fields.release_slug.trim() || postSlug.trim();
}

/** The fields as the editor holds them, from the cms_content.challenge column. */
export function challengeFromRow(raw: unknown, postSlug: string): ChallengeFields {
  const fields = parseChallengeFields(raw) ?? EMPTY_CHALLENGE_FIELDS;
  return fields.release_slug === postSlug ? { ...fields, release_slug: "" } : fields;
}

/** What cms_save_draft stores in cms_content.challenge. */
export function challengeForSave(fields: ChallengeFields, postSlug: string): ChallengeFields {
  const links: ChallengeFields["links"] = {};
  for (const [kind, url] of Object.entries(fields.links) as [keyof ChallengeFields["links"], string | undefined][]) {
    if (url?.trim()) links[kind] = url.trim();
  }
  return {
    release_slug: releaseSlugFor(fields, postSlug),
    loader: fields.loader,
    minecraft_version: fields.minecraft_version.trim(),
    links,
    video: fields.video,
    gallery: fields.gallery.map((item) => ({ asset_id: item.asset_id })),
    install_notes: fields.install_notes.trim(),
    commands: fields.commands.map(({ command, description }) => ({ command, description })),
    settings: fields.settings.map(({ category, name, default: fallback, description, config_key }) => ({
      category,
      name,
      default: fallback,
      description,
      config_key,
    })),
  };
}

export { challengeReleasesUrl } from "@repo/cms";

export type FieldCheck<T> = { ok: true; value: T } | { ok: false; error: string };

/** One field through its schema: the cleaned value, or the first message to show. */
export function checkField<T>(schema: z.ZodType<T>, input: unknown): FieldCheck<T> {
  const result = schema.safeParse(input);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: result.error.issues[0]?.message ?? "That doesn't look right." };
}

/** A pasted YouTube link as the stored video. Blank removes it. */
export function videoFromUrl(text: string): FieldCheck<Embed | null> {
  if (!text.trim()) return { ok: true, value: null };
  const embed = parseEmbedUrl(text);
  if (embed?.provider === "youtube") return { ok: true, value: embed };
  return { ok: false, error: "Paste a YouTube link, like https://www.youtube.com/watch?v=…" };
}

/** The link the video field shows for a stored video. */
export function videoUrl(video: Embed | null): string {
  return video ? `https://www.youtube.com/watch?v=${video.id}` : "";
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Settings by their `/challenge set` category, in README order. */
export function settingGroups(settings: ChallengeSetting[]): { category: string; settings: ChallengeSetting[] }[] {
  const groups = new Map<string, ChallengeSetting[]>();
  for (const setting of settings) groups.set(setting.category, [...(groups.get(setting.category) ?? []), setting]);
  return [...groups].map(([category, list]) => ({ category, settings: list }));
}

/** "9 commands, 24 settings in 7 groups." Null when the README had neither. */
export function readmeSummary({ commands, settings }: ChallengeReadme): string | null {
  if (commands.length === 0 && settings.length === 0) return null;
  const groups = settingGroups(settings).length;
  return `${count(commands.length, "command", "commands")}, ${count(settings.length, "setting", "settings")}${
    groups > 0 ? ` in ${count(groups, "group", "groups")}` : ""
  }.`;
}
