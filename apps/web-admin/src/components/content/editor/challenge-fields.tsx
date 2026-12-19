"use client";

import { useId, useState, type ComponentProps } from "react";
import { Check, ExternalLink } from "lucide-react";
import {
  CHALLENGE_LINK_HOSTS,
  CHALLENGES_REPO,
  MAX_INSTALL_NOTES_LENGTH,
  type ChallengeFields as Fields,
  type ChallengeLinkKind,
  type ChallengeLoader,
} from "@repo/cms";
import { Input, NativeSelect, NativeSelectOption, Textarea } from "@repo/ui";
import {
  challengeReleasesUrl,
  checkField,
  releaseSlugFor,
  videoFromUrl,
  videoUrl,
  type FieldCheck,
} from "@/lib/cms/challenge";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import {
  CHALLENGE_LINK_NAMES,
  challengeLinkSchema,
  minecraftVersionSchema,
  releaseSlugSchema,
} from "@/schemas/cms";
import { FormField } from "../form-field";
import { ChallengeGallery } from "./challenge-gallery";
import { ChallengeReference } from "./challenge-reference";
import type { EditorImage } from "./content-editor";
import { Counter } from "./counter";

const LOADERS: Record<ChallengeLoader, string> = { paper: "Paper plugin", fabric: "Fabric mod" };
const LINK_KINDS = Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[];
const LINK_SCHEMAS = Object.fromEntries(LINK_KINDS.map((kind) => [kind, challengeLinkSchema(kind)])) as Record<
  ChallengeLinkKind,
  ReturnType<typeof challengeLinkSchema>
>;
const text = (value: string) => value;

type CheckedInputProps<T> = {
  id: string;
  value: T;
  format: (value: T) => string;
  parse: (text: string) => FieldCheck<T>;
  onCommit: (value: T) => void;
} & Omit<ComponentProps<typeof Input>, "id" | "value" | "onChange">;

/**
 * A text field that only hands over values that pass its check. What doesn't
 * pass stays in the field with the reason under it, and the draft keeps its
 * last good value, so autosave never sends half a link.
 */
function CheckedInput<T>({ id, value, format, parse, onCommit, ...props }: CheckedInputProps<T>) {
  const [draft, setDraft] = useState(() => format(value));
  const [committed, setCommitted] = useState(() => format(value));
  // Changed from outside (a restored draft): show that instead.
  const current = format(value);
  if (current !== committed) {
    setCommitted(current);
    setDraft(current);
  }
  const check = parse(draft);
  return (
    <>
      <Input
        id={id}
        value={draft}
        aria-invalid={!check.ok}
        aria-describedby={check.ok ? undefined : `${id}-error`}
        onChange={(event) => {
          setDraft(event.target.value);
          const result = parse(event.target.value);
          if (!result.ok) return;
          setCommitted(format(result.value));
          onCommit(result.value);
        }}
        {...props}
      />
      {!check.ok && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {check.error} Not saved until it&apos;s fixed.
        </p>
      )}
    </>
  );
}

interface ChallengeFieldsProps {
  value: Fields;
  /** The post's slug: what an empty release slug falls back to. */
  postSlug: string;
  images: Record<string, EditorImage>;
  defaultAlt: string;
  onChange: (update: (current: Fields) => Fields) => void;
  onImage: (asset: CmsMediaItem) => void;
}

/** The Challenge tab: where it is released, what it runs on, and what the page shows beside the text. */
export function ChallengeFields({ value, postSlug, images, defaultAlt, onChange, onImage }: ChallengeFieldsProps) {
  const uid = useId();
  const set = <K extends keyof Fields>(key: K, next: Fields[K]) => onChange((current) => ({ ...current, [key]: next }));
  const setLink = (kind: ChallengeLinkKind, url: string) =>
    onChange((current) => {
      const links = Object.fromEntries(Object.entries(current.links).filter(([key]) => key !== kind));
      return { ...current, links: url ? { ...links, [kind]: url } : links };
    });
  const releaseSlug = releaseSlugFor(value, postSlug);

  return (
    <div className="space-y-5">
      <FormField
        label="Release slug"
        htmlFor={`${uid}-release`}
        hint={
          <>
            Folder name in {CHALLENGES_REPO}. Releases are tagged {releaseSlug || "<slug>"}/v&lt;version&gt;. Empty:
            the post&apos;s slug.{" "}
            {releaseSlug && (
              <a
                href={challengeReleasesUrl(releaseSlug)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
              >
                Releases on GitHub
                <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </>
        }
      >
        <CheckedInput
          id={`${uid}-release`}
          value={value.release_slug}
          format={text}
          parse={(input) => checkField(releaseSlugSchema, input)}
          onCommit={(next) => set("release_slug", next)}
          placeholder={postSlug}
          maxLength={80}
        />
      </FormField>
      <FormField label="Type" htmlFor={`${uid}-loader`}>
        <NativeSelect
          id={`${uid}-loader`}
          value={value.loader}
          onChange={(event) => set("loader", event.target.value as ChallengeLoader)}
          className="w-full"
        >
          {Object.entries(LOADERS).map(([loader, label]) => (
            <NativeSelectOption key={loader} value={loader}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Minecraft version" htmlFor={`${uid}-version`} hint="The version the latest release runs on.">
        <CheckedInput
          id={`${uid}-version`}
          value={value.minecraft_version}
          format={text}
          parse={(input) => checkField(minecraftVersionSchema, input)}
          onCommit={(next) => set("minecraft_version", next)}
          placeholder="26.4.1"
          className="w-36"
        />
      </FormField>

      <div className="space-y-3 border-t pt-4">
        {LINK_KINDS.map((kind) => (
          <FormField key={kind} label={CHALLENGE_LINK_NAMES[kind]} htmlFor={`${uid}-${kind}`}>
            <CheckedInput
              id={`${uid}-${kind}`}
              type="url"
              value={value.links[kind] ?? ""}
              format={text}
              parse={(input) => checkField(LINK_SCHEMAS[kind], input)}
              onCommit={(next) => setLink(kind, next)}
              placeholder={`https://${CHALLENGE_LINK_HOSTS[kind]}/…`}
            />
          </FormField>
        ))}
        <p className="text-xs text-muted-foreground">Empty: no button for that site.</p>
      </div>

      <FormField
        label="YouTube video"
        htmlFor={`${uid}-video`}
        hint={
          value.video ? (
            <span className="inline-flex items-center gap-1">
              <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
              YouTube video {value.video.id}
            </span>
          ) : (
            "Shown at the top of the challenge page. Empty: no video."
          )
        }
      >
        <CheckedInput
          id={`${uid}-video`}
          type="url"
          value={value.video}
          format={videoUrl}
          parse={videoFromUrl}
          onCommit={(next) => set("video", next)}
          placeholder="https://www.youtube.com/watch?v=…"
        />
      </FormField>

      <ChallengeGallery
        gallery={value.gallery}
        images={images}
        defaultAlt={defaultAlt}
        onChange={(update) => onChange((current) => ({ ...current, gallery: update(current.gallery) }))}
        onImage={onImage}
      />

      <FormField
        label="Install notes"
        htmlFor={`${uid}-notes`}
        hint={
          <>
            Shown under the standard install steps. Blank lines split paragraphs.{" "}
            <Counter value={value.install_notes} max={MAX_INSTALL_NOTES_LENGTH} />
          </>
        }
      >
        <Textarea
          id={`${uid}-notes`}
          value={value.install_notes}
          maxLength={MAX_INSTALL_NOTES_LENGTH}
          rows={4}
          onChange={(event) => set("install_notes", event.target.value)}
        />
      </FormField>

      <ChallengeReference
        loader={value.loader}
        releaseSlug={releaseSlug}
        commands={value.commands}
        settings={value.settings}
        onApply={({ commands, settings }) => onChange((current) => ({ ...current, commands, settings }))}
      />
    </div>
  );
}
