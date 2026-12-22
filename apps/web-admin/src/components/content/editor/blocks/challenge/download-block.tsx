"use client";

import { useId } from "react";
import type { ReactNodeViewProps } from "@tiptap/react";
import { Download, ExternalLink } from "lucide-react";
import {
  CHALLENGE_LINK_HOSTS,
  CHALLENGES_REPO,
  challengeReleasesUrl,
  cleanChallengeDownloadAttrs,
  type ChallengeLinkKind,
  type ChallengeLoader,
} from "@repo/cms";
import { NativeSelectOption } from "@repo/ui";
import { checkField } from "@/lib/cms/challenge";
import { CHALLENGE_LINK_NAMES, challengeLinkSchema, minecraftVersionSchema, releaseSlugSchema } from "@/schemas/cms";
import { NativeSelect } from "@/components/content/editor/lockable";
import { FormField } from "@/components/content/form-field";
import { ChallengeBlockCard } from "./challenge-block-card";
import { CheckedInput } from "./checked-input";

// The challenge's release and platform data. It draws nothing in the body:
// the public page shows it as the download box at the top.

export const LOADER_NAMES: Record<ChallengeLoader, string> = { paper: "Paper plugin", fabric: "Fabric mod" };
const LINK_KINDS = Object.keys(CHALLENGE_LINK_HOSTS) as ChallengeLinkKind[];
const LINK_SCHEMAS = Object.fromEntries(LINK_KINDS.map((kind) => [kind, challengeLinkSchema(kind)])) as Record<
  ChallengeLinkKind,
  ReturnType<typeof challengeLinkSchema>
>;

export function DownloadBlockView({ node, updateAttributes, deleteNode, selected }: ReactNodeViewProps) {
  const uid = useId();
  const attrs = cleanChallengeDownloadAttrs(node.attrs);
  const setLink = (kind: ChallengeLinkKind, url: string) => {
    const links = Object.fromEntries(Object.entries(attrs.links).filter(([key]) => key !== kind));
    updateAttributes({ links: url ? { ...links, [kind]: url } : links });
  };

  return (
    <ChallengeBlockCard
      icon={Download}
      title="Download"
      caption="Shows as the download box at the top of the page."
      selected={selected}
      onRemove={deleteNode}
    >
      <FormField
        label="Release slug"
        htmlFor={`${uid}-release`}
        hint={
          <>
            Folder name in {CHALLENGES_REPO}. Releases are tagged {attrs.releaseSlug || "<slug>"}/v&lt;version&gt;.{" "}
            {attrs.releaseSlug && (
              <a
                href={challengeReleasesUrl(attrs.releaseSlug)}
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
          value={attrs.releaseSlug}
          parse={(input) => checkField(releaseSlugSchema, input)}
          onCommit={(releaseSlug) => updateAttributes({ releaseSlug })}
          placeholder="random-letter-blocks"
          maxLength={80}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Type" htmlFor={`${uid}-loader`}>
          <NativeSelect
            id={`${uid}-loader`}
            value={attrs.loader}
            onChange={(event) => updateAttributes({ loader: event.target.value as ChallengeLoader })}
            className="w-full"
          >
            {Object.entries(LOADER_NAMES).map(([loader, label]) => (
              <NativeSelectOption key={loader} value={loader}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Minecraft version" htmlFor={`${uid}-version`} hint="The version the latest release runs on.">
          <CheckedInput
            id={`${uid}-version`}
            value={attrs.minecraftVersion}
            parse={(input) => checkField(minecraftVersionSchema, input)}
            onCommit={(minecraftVersion) => updateAttributes({ minecraftVersion })}
            placeholder="26.4.1"
          />
        </FormField>
      </div>
      <div className="space-y-3 border-t pt-4">
        {LINK_KINDS.map((kind) => (
          <FormField key={kind} label={CHALLENGE_LINK_NAMES[kind]} htmlFor={`${uid}-${kind}`}>
            <CheckedInput
              id={`${uid}-${kind}`}
              type="url"
              value={attrs.links[kind] ?? ""}
              parse={(input) => checkField(LINK_SCHEMAS[kind], input)}
              onCommit={(url) => setLink(kind, url)}
              placeholder={`https://${CHALLENGE_LINK_HOSTS[kind]}/…`}
            />
          </FormField>
        ))}
        <p className="text-xs text-muted-foreground">Empty: no button for that site.</p>
      </div>
    </ChallengeBlockCard>
  );
}
