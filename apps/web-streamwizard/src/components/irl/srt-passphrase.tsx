"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Copy, Eye, EyeOff, Lock, LockOpen, ShieldAlert } from "lucide-react";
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

  // One thing at a time: while the streamer types their own passphrase, the
  // current one and its buttons are hidden, so there is only one field.
  const header = (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm font-medium">SRT passphrase</span>
      {/* Icon plus word, never colour alone. */}
      <span className="text-muted-foreground flex items-center gap-1 text-xs">
        {current ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
        {current ? "On" : "Off"}
      </span>
    </div>
  );

  let body: ReactNode;
  if (editing) {
    body = (
      <div className="space-y-2">
        <Label htmlFor={draftId}>Your own passphrase</Label>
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
        <div id={`${draftId}-hint`} className="text-muted-foreground space-y-1 text-xs">
          {problem && (
            <p className="text-destructive" role="alert">
              {problem}
            </p>
          )}
          <ul className="list-disc space-y-0.5 pl-4">
            <li>16 to 79 characters, no spaces.</li>
            <li>Not a password you use anywhere else.</li>
          </ul>
        </div>
        <div className="flex gap-2">
          <Button size="sm" disabled={disabled || !draft || !!problem} onClick={() => save(draft, "Passphrase saved.")}>
            Save
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  } else if (!current) {
    body = (
      <div className="space-y-2">
        <p className="text-muted-foreground flex gap-1.5 text-xs">
          <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" />
          Recommended. It encrypts your video, and your stream key alone can no longer stream to your account.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={disabled} onClick={() => save("generate", "Passphrase on. Add it to your app.")}>
            Turn on
          </Button>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
            Set your own
          </Button>
        </div>
      </div>
    );
  } else {
    body = (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Input
            id={fieldId}
            readOnly
            type={shown ? "text" : "password"}
            value={current}
            className="font-mono text-xs"
            aria-label={`SRT passphrase of ${streamKey.label}`}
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
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer">Where does it go in my app?</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            <li>Larix, IRL Pro: the SRT passphrase field.</li>
            <li>
              OBS: add <code>&amp;passphrase=</code> and the passphrase to the end of the SRT URL. Has it got{" "}
              <code>&amp;</code>, <code>?</code>, <code>#</code> or <code>%</code>? URL-encode them (<code>&amp;</code>{" "}
              becomes <code>%26</code>).
            </li>
            <li>After a change, your app may need one retry to connect.</li>
          </ul>
        </details>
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
            description="Your video is no longer encrypted, and your stream key alone can stream to your account again. A stream that uses the passphrase ends within about a minute."
            action="Turn off"
            onConfirm={() => save(null, "Passphrase off.")}
          />
        </div>
      </div>
    );
  }

  return (
    <section aria-label={`SRT passphrase of ${streamKey.label}`} className="space-y-2 border-t pt-3">
      {header}
      {body}
    </section>
  );
}
