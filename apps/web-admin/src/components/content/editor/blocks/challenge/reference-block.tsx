"use client";

import { useState } from "react";
import type { ReactNodeViewProps } from "@tiptap/react";
import { ClipboardPaste, Download, ExternalLink, Loader2, SlidersHorizontal, Terminal } from "lucide-react";
import { toast } from "sonner";
import { challengeSourceUrl, isValidSlug, type ChallengeReadme } from "@repo/cms";
import { importChallengeReadmeAction } from "@/actions/cms/challenge-readme";
import { referenceSummary, type ReferenceKind } from "@/lib/cms/challenge";
import { draftCommands, draftSettings } from "@/lib/cms/challenge-rows";
import { EditButton, useLocked } from "@/components/content/editor/lockable";
import { ConfirmButton } from "@/components/content/confirm-button";
import { ChallengeBlockCard, useDownloadAttrs } from "./challenge-block-card";
import { CommandsEditor } from "./commands-editor";
import { PasteReadmeDialog } from "./paste-readme-dialog";
import { SettingsEditor } from "./settings-editor";
import { guardRequest } from "@/lib/actions/guard-request";

// The commands block and the settings block. Type the list in place, or fill
// it from the challenge's README: from GitHub (with the download block's
// release slug and type) or a paste. Every change is a normal edit, so
// autosave and undo work as usual.

const KINDS = {
  commands: {
    title: "Commands",
    icon: Terminal,
    caption: "The commands list on the page. Type them here, or import them from the README.",
    missing: "That README has no Commands table.",
  },
  settings: {
    title: "Settings",
    icon: SlidersHorizontal,
    caption: "The settings reference on the page, by category. Type them here, or import them from the README.",
    missing: "That README has no Settings tables.",
  },
} as const;

function ReferenceBlockView({
  kind,
  editor,
  node,
  updateAttributes,
  deleteNode,
  selected,
}: ReactNodeViewProps & { kind: ReferenceKind }) {
  const config = KINDS[kind];
  const locked = useLocked();
  const download = useDownloadAttrs(editor);
  const [importing, setImporting] = useState(false);
  const [pasting, setPasting] = useState(false);
  /** What an import found, waiting for Apply. */
  const [pending, setPending] = useState<ChallengeReadme | null>(null);
  const commands = kind === "commands" ? draftCommands(node.attrs) : [];
  const settings = kind === "settings" ? draftSettings(node.attrs) : [];
  const empty = commands.length === 0 && settings.length === 0;
  const source = download && isValidSlug(download.releaseSlug) ? download : null;
  const name = config.title.toLowerCase();

  const found = (readme: ChallengeReadme) => {
    if (!referenceSummary(kind, readme)) return void toast.error(config.missing);
    setPending(readme);
  };

  const importFromGitHub = async () => {
    if (!source) return;
    setImporting(true);
    try {
      const result = await guardRequest(() =>
        importChallengeReadmeAction({ loader: source.loader, releaseSlug: source.releaseSlug }),
      );
      if (!result) return;
      const { data, error } = result;
      if (error || !data) return void toast.error(error ?? "Couldn't import the README. Try again?");
      found(data);
    } finally {
      setImporting(false);
    }
  };

  return (
    <ChallengeBlockCard
      icon={config.icon}
      title={config.title}
      caption={config.caption}
      selected={selected}
      onRemove={deleteNode}
    >
      <div className="flex flex-wrap items-center gap-2">
        <EditButton
          type="button"
          size="sm"
          variant="outline"
          disabled={importing || !source}
          title={source ? undefined : "Add a Download block with the release slug first."}
          onClick={() => void importFromGitHub()}
        >
          {importing ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
          {importing ? "Importing…" : "Import from GitHub"}
        </EditButton>
        <EditButton type="button" size="sm" variant="outline" disabled={importing} onClick={() => setPasting(true)}>
          <ClipboardPaste aria-hidden />
          Paste README
        </EditButton>
        {source && (
          <a
            href={challengeSourceUrl(source.loader, source.releaseSlug)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            README on GitHub
            <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
        {!empty && (
          <ConfirmButton
            title={`Clear the ${name}?`}
            description="The page stops listing them. Undo brings them back."
            confirmLabel="Clear"
            cancelLabel="Keep them"
            onConfirm={() => updateAttributes({ [kind]: [] })}
          >
            <EditButton type="button" size="sm" variant="ghost" className="ml-auto text-muted-foreground">
              Clear
            </EditButton>
          </ConfirmButton>
        )}
      </div>
      {!source && (
        <p className="text-xs text-muted-foreground">
          To import from GitHub, add a Download block with the release slug.
        </p>
      )}

      {kind === "commands" ? (
        <CommandsEditor commands={commands} onChange={(next) => updateAttributes({ commands: next })} />
      ) : (
        <SettingsEditor settings={settings} onChange={(next) => updateAttributes({ settings: next })} />
      )}

      {pasting && !locked && (
        <PasteReadmeDialog
          kind={kind}
          missing={config.missing}
          onClose={() => setPasting(false)}
          onRead={(readme) => {
            setPasting(false);
            found(readme);
          }}
        />
      )}
      <ConfirmButton
        open={pending !== null && !locked}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Use these ${name}?`}
        description={`${pending ? referenceSummary(kind, pending) : ""}${empty ? "" : " Replaces what's here now."}`}
        confirmLabel="Apply"
        cancelLabel="Cancel"
        onConfirm={() => {
          if (pending) updateAttributes({ [kind]: pending[kind] });
          setPending(null);
        }}
      />
    </ChallengeBlockCard>
  );
}

export function CommandsBlockView(props: ReactNodeViewProps) {
  return <ReferenceBlockView kind="commands" {...props} />;
}

export function SettingsBlockView(props: ReactNodeViewProps) {
  return <ReferenceBlockView kind="settings" {...props} />;
}
