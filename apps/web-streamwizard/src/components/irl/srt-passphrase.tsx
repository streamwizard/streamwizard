"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Copy, Eye, EyeOff, ShieldAlert } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Button,
  Input,
  Label,
} from "@repo/ui";
import { setSrtPassphrase } from "@/actions/irl/ingest-keys";
import { srtPassphraseProblem } from "@/lib/srt-passphrase";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";

// SWIRL-502: an optional SRT passphrase per stream key. Off by default; the
// panel pushes the streamer to turn it on.

async function copyPassphrase(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("Passphrase copied");
  } catch {
    toast.error("Couldn't copy the passphrase. Show it and copy it by hand.");
  }
}

function Confirm({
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
  const [shown, setShown] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const current = streamKey.srt_passphrase;
  const fieldId = `srt-passphrase-${streamKey.id}`;
  const draftId = `srt-passphrase-own-${streamKey.id}`;
  const problem = draft ? srtPassphraseProblem(draft, streamKey.stream_key) : null;
  const disabled = !canInteract || busy;

  const save = async (value: "generate" | string | null, done: string) => {
    setBusy(true);
    const { data, error } = await setSrtPassphrase(streamKey.id, value);
    setBusy(false);
    if (error || !data) {
      toast.error(error ?? "Couldn't save the passphrase. Try again?");
      return;
    }
    onSaved(data);
    setEditing(false);
    setDraft("");
    toast.success(done);
  };

  const ownForm = editing && (
    <div className="space-y-1.5">
      <Label htmlFor={draftId}>Your own passphrase</Label>
      <div className="flex items-center gap-2">
        <Input
          id={draftId}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${draftId}-hint`}
          disabled={busy}
        />
        <Button size="sm" disabled={disabled || !draft || !!problem} onClick={() => save(draft, "Passphrase saved.")}>
          Save
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
      <div id={`${draftId}-hint`} className="text-muted-foreground space-y-1 text-xs">
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        <p>10 to 79 characters, no spaces. Mix 3 of: lower case, upper case, digits, symbols, or use 16+ characters.</p>
        <p>Don&apos;t reuse a password from another site.</p>
        <p>
          Using <code>&amp;</code>, <code>?</code>, <code>#</code> or <code>%</code>? In OBS, URL-encode them (for
          example <code>&amp;</code> becomes <code>%26</code>).
        </p>
      </div>
    </div>
  );

  if (!current) {
    return (
      <div className="space-y-3">
        <Alert>
          <ShieldAlert />
          <AlertTitle>SRT passphrase is off</AlertTitle>
          <AlertDescription>
            We strongly recommend turning it on. Without it, your stream key travels unencrypted. With it, the key alone
            is not enough to stream, and your video is encrypted.
          </AlertDescription>
        </Alert>
        {!editing && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => save("generate", "Passphrase on. Add it to your app.")}
            >
              Turn on
            </Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
              Set your own
            </Button>
          </div>
        )}
        {ownForm}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={fieldId}>SRT passphrase</Label>
        <div className="flex items-center gap-2">
          <Input
            id={fieldId}
            readOnly
            type={shown ? "text" : "password"}
            value={current}
            className="font-mono text-xs"
            aria-describedby={`${fieldId}-hint`}
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={shown ? "Hide passphrase" : "Show passphrase"}
            aria-pressed={shown}
            onClick={() => setShown((s) => !s)}
          >
            {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`Copy passphrase of ${streamKey.label}`}
            onClick={() => copyPassphrase(current)}
          >
            <Copy className="h-4 w-4" />
          </Button>
        </div>
        <p id={`${fieldId}-hint`} className="text-muted-foreground text-xs">
          Your app needs the same passphrase. Larix and IRL Pro: the SRT passphrase field. OBS: add{" "}
          <code>&amp;passphrase=&lt;passphrase&gt;</code> to the SRT URL. A change takes effect within about a minute
          and ends a stream that uses the old one.
        </p>
      </div>
      {!editing && (
        <div className="flex flex-wrap gap-2">
          <Confirm
            trigger={
              <Button size="sm" variant="outline" disabled={disabled}>
                Generate new
              </Button>
            }
            title="Make a new passphrase?"
            description="The old one stops working within about a minute. A stream that uses it ends."
            action="Generate new"
            onConfirm={() => save("generate", "New passphrase ready. Update your app.")}
          />
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
            Set your own
          </Button>
          <Confirm
            trigger={
              <Button size="sm" variant="ghost" disabled={disabled}>
                Turn off
              </Button>
            }
            title="Turn off the passphrase?"
            description="Your stream key will travel unencrypted again, and the key alone is enough to stream as you. A stream that uses the passphrase ends within about a minute."
            action="Turn off"
            onConfirm={() => save(null, "Passphrase off.")}
          />
        </div>
      )}
      {ownForm}
    </div>
  );
}
