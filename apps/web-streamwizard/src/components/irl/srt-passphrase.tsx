"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ChevronDown, CircleAlert, KeyRound, Lock, LockOpen, ShieldCheck } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Label,
} from "@repo/ui";
import { setSrtPassphrase } from "@/actions/irl/ingest-keys";
import { generateSrtPassphrase, passphraseFieldState } from "@/lib/srt-passphrase";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { SecretField } from "./secret-field";

// SWIRL-502: an optional SRT passphrase per stream key, as ONE field. Empty =
// off. Generate fills the field, the streamer may also type their own; Save
// sends whatever is in the field.

export function Confirm({
  trigger,
  title,
  description,
  action,
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SrtPassphrase({
  streamKey,
  canInteract,
  onSaved,
}: {
  streamKey: IngestStreamKey;
  canInteract: boolean;
  onSaved: (key: IngestStreamKey) => void;
}) {
  const saved = streamKey.srt_passphrase;
  const [value, setValue] = useState(saved ?? "");
  const [busyWith, setBusyWith] = useState<"save" | "off" | null>(null);
  const busy = busyWith !== null;

  const fieldId = `srt-passphrase-${streamKey.id}`;
  const hintId = `${fieldId}-hint`;
  const { problem, changed, canSave } = passphraseFieldState(value, saved, streamKey.stream_key);
  const disabled = !canInteract || busy;

  const save = async (next: string | null, done: string) => {
    setBusyWith(next === null ? "off" : "save");
    const { data, error } = await setSrtPassphrase(streamKey.id, next);
    setBusyWith(null);
    if (error || !data) {
      toast.error(error ?? "Couldn't save the passphrase. Try again?");
      return;
    }
    onSaved(data);
    setValue(data.srt_passphrase ?? "");
    toast.success(done);
  };

  const saveButton = (
    <Button
      size="sm"
      disabled={disabled || !canSave}
      onClick={saved ? undefined : () => save(value, "Passphrase on. Add it to your app.")}
    >
      {busyWith === "save" ? "Saving…" : "Save"}
    </Button>
  );

  return (
    <section aria-label={`SRT passphrase of ${streamKey.label}`} className="bg-muted/50 space-y-3 rounded-lg p-4">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={fieldId}>SRT passphrase</Label>
        {/* Icon plus word, never colour alone. */}
        <span className={`flex items-center gap-1.5 text-sm ${saved ? "text-foreground" : "text-muted-foreground"}`}>
          {saved ? <Lock className="size-4" aria-hidden /> : <LockOpen className="size-4" aria-hidden />}
          {saved ? "On" : "Off"}
        </span>
      </div>

      {!saved && (
        <p className="text-muted-foreground flex gap-2 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          Recommended. It encrypts your video, and the stream key alone can no longer stream.
        </p>
      )}

      <SecretField
        id={fieldId}
        what="Passphrase"
        value={value}
        onChange={setValue}
        readOnly={!canInteract}
        disabled={busy}
        copyDisabled={changed}
        invalid={!!problem}
        describedBy={hintId}
        placeholder="Generate or type one"
      />

      <div id={hintId} aria-live="polite" className="space-y-1 text-sm">
        <p className="text-muted-foreground">16 to 79 characters, no spaces. Not a password you use anywhere else.</p>
        {problem && (
          <p className="text-destructive flex gap-1.5">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {problem}
          </p>
        )}
        {canSave && <p className="text-foreground">Not saved yet.</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => setValue(generateSrtPassphrase())}>
          <KeyRound />
          Generate
        </Button>
        {saved ? (
          <Confirm
            trigger={saveButton}
            title="Change the passphrase?"
            description="A stream that uses the old one ends within about a minute."
            action="Change"
            onConfirm={() => save(value, "Passphrase changed. Update your app.")}
          />
        ) : (
          saveButton
        )}
        {changed && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setValue(saved ?? "")}>
            Cancel
          </Button>
        )}
        {saved && (
          <Confirm
            trigger={
              <Button size="sm" variant="ghost" className="ml-auto" disabled={disabled}>
                Turn off
              </Button>
            }
            title="Turn off the passphrase?"
            description="Your video is no longer encrypted, and the stream key alone can stream again. A stream that uses the passphrase ends within about a minute."
            action="Turn off"
            onConfirm={() => save(null, "Passphrase off.")}
          />
        )}
      </div>

      <Collapsible>
        <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-sm underline-offset-4 hover:underline">
          Where does it go in my app?
          <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="text-muted-foreground mt-2 list-disc space-y-1 pl-5 text-sm">
            <li>Larix, IRL Pro: the SRT passphrase field.</li>
            <li>
              OBS: add <code className="font-mono">&amp;passphrase=</code> and the passphrase to the end of the SRT URL.
              URL-encode <code className="font-mono">&amp;</code>, <code className="font-mono">?</code>,{" "}
              <code className="font-mono">#</code> and <code className="font-mono">%</code> in it.
            </li>
            <li>After a change, your app may need one retry to connect.</li>
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
