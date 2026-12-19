"use client";

import { useId, useState } from "react";
import { ClipboardPaste, Download, ExternalLink, Loader2, Terminal } from "lucide-react";
import { toast } from "sonner";
import {
  challengeSourceUrl,
  isValidSlug,
  parseChallengeReadme,
  type ChallengeCommand,
  type ChallengeLoader,
  type ChallengeReadme,
  type ChallengeSetting,
} from "@repo/cms";
import { Button, Label, Textarea } from "@repo/ui";
import { importChallengeReadmeAction } from "@/actions/cms/challenge-readme";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { readmeSummary } from "@/lib/cms/challenge";
import { ConfirmButton } from "../confirm-button";
import { ChallengeReferencePreview } from "./challenge-reference-preview";

// The challenge's commands and settings. The README in the challenges repo is
// the one place they are written down: this only imports them, from GitHub or
// a paste, and shows what the page will list. Applying puts them on the draft
// like any other edit, so autosave and undo work as usual.

const EMPTY_README: ChallengeReadme = { commands: [], settings: [] };

interface ChallengeReferenceProps {
  loader: ChallengeLoader;
  /** The release slug the challenge resolves to (the post's slug when unset). */
  releaseSlug: string;
  commands: ChallengeCommand[];
  settings: ChallengeSetting[];
  onApply: (readme: ChallengeReadme) => void;
}

function PasteReadmeDialog({ onRead, onClose }: { onRead: (readme: ChallengeReadme) => void; onClose: () => void }) {
  const uid = useId();
  const [markdown, setMarkdown] = useState("");
  const [error, setError] = useState<string | null>(null);

  const read = () => {
    const readme = parseChallengeReadme(markdown);
    if (!readmeSummary(readme)) return setError("No commands or settings in that. Paste the whole README, tables included.");
    onRead(readme);
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-2xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Paste a README</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            For a README that isn&apos;t on main yet. The Commands table and the Settings tables come across; the rest
            is ignored.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <Label htmlFor={`${uid}-readme`} className="sr-only">
          README Markdown
        </Label>
        <Textarea
          id={`${uid}-readme`}
          value={markdown}
          rows={14}
          className="max-h-[50vh] font-mono text-xs"
          placeholder="# Minecraft, but…"
          aria-invalid={!!error}
          aria-describedby={error ? `${uid}-error` : undefined}
          onChange={(event) => {
            setMarkdown(event.target.value);
            setError(null);
          }}
        />
        {error && (
          <p id={`${uid}-error`} className="text-xs text-destructive">
            {error}
          </p>
        )}
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={read} disabled={!markdown.trim()}>
            Read it
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The "Commands and settings" part of the Challenge tab. */
export function ChallengeReference({ loader, releaseSlug, commands, settings, onApply }: ChallengeReferenceProps) {
  const [importing, setImporting] = useState(false);
  const [pasting, setPasting] = useState(false);
  /** What an import found, waiting for Apply. */
  const [pending, setPending] = useState<ChallengeReadme | null>(null);
  const hasSlug = isValidSlug(releaseSlug);
  const empty = commands.length === 0 && settings.length === 0;

  const found = (readme: ChallengeReadme) => {
    if (!readmeSummary(readme)) return void toast.error("That README has no Commands or Settings tables.");
    setPending(readme);
  };

  const importFromGitHub = async () => {
    setImporting(true);
    try {
      const { data, error } = await importChallengeReadmeAction({ loader, releaseSlug });
      if (error || !data) return void toast.error(error ?? "Couldn't import the README. Try again?");
      found(data);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <Label>Commands and settings</Label>
        <p className="text-xs text-muted-foreground">
          Imported from the README on main. Import again after you change the plugin.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={importing || !hasSlug}
          title={hasSlug ? undefined : "Set the release slug first."}
          onClick={() => void importFromGitHub()}
        >
          {importing ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
          {importing ? "Importing…" : "Import from GitHub"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={importing} onClick={() => setPasting(true)}>
          <ClipboardPaste aria-hidden />
          Paste README
        </Button>
        {hasSlug && (
          <a
            href={challengeSourceUrl(loader, releaseSlug)}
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
            title="Clear commands and settings?"
            description="The challenge page stops listing them until you import again."
            confirmLabel="Clear"
            cancelLabel="Keep them"
            onConfirm={() => onApply(EMPTY_README)}
          >
            <Button type="button" size="sm" variant="ghost" className="ml-auto text-muted-foreground">
              Clear
            </Button>
          </ConfirmButton>
        )}
      </div>

      {empty ? (
        <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-6 text-center">
          <Terminal className="size-5 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">No commands or settings yet</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            The challenge&apos;s README is where they&apos;re written down. Import it and the page shows a commands list
            and a settings reference.
          </p>
        </div>
      ) : (
        <ChallengeReferencePreview commands={commands} settings={settings} />
      )}

      {pasting && (
        <PasteReadmeDialog
          onClose={() => setPasting(false)}
          onRead={(readme) => {
            setPasting(false);
            found(readme);
          }}
        />
      )}
      <ConfirmButton
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title="Use these commands and settings?"
        description={`${pending ? readmeSummary(pending) : ""} Replaces what's here now.`}
        confirmLabel="Apply"
        cancelLabel="Cancel"
        onConfirm={() => {
          if (pending) onApply(pending);
          setPending(null);
        }}
      />
    </div>
  );
}
