"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, KeyRound, Lock, LockOpen, ShieldCheck } from "lucide-react";
import { Button, Label } from "@repo/ui";
import { setSrtPassphrase } from "@/actions/irl/ingest-keys";
import { guardRequest } from "@/lib/actions/guard-request";
import { generateSrtPassphrase, passphraseFieldState } from "@/lib/irl/srt-passphrase";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { ConfirmDialog } from "./confirm-dialog";
import { Disclosure } from "./disclosure";
import { SecretField } from "./secret-field";

interface SrtPassphrasePanelProps {
  streamKey: IngestStreamKey;
  /** The passphrase that is on now, or null when it's off. */
  saved: string | null;
  canInteract: boolean;
  onSaved: (passphrase: string | null) => void;
}

/**
 * The optional SRT passphrase of a stream key, as one field: empty is off.
 * Generate fills the field, the streamer may also type one, and Save sends
 * what is in it.
 */
export function SrtPassphrasePanel({ streamKey, saved, canInteract, onSaved }: SrtPassphrasePanelProps) {
  const [value, setValue] = useState(saved ?? "");
  const [busyWith, setBusyWith] = useState<"save" | "off" | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const fieldId = `srt-passphrase-${streamKey.id}`;
  const hintId = `${fieldId}-hint`;
  const { problem, changed, canSave } = passphraseFieldState(value, saved, streamKey.stream_key_prefix);
  const busy = busyWith !== null;
  const disabled = !canInteract || busy;

  const save = async (next: string | null, done: string) => {
    setBusyWith(next === null ? "off" : "save");
    const answer = await guardRequest(() => setSrtPassphrase(streamKey.id, next));
    setBusyWith(null);
    // The button that was used is off or gone now, so the keyboard goes on from
    // the panel. Not from the field: that opens the keyboard on a phone.
    requestAnimationFrame(() => panelRef.current?.focus());
    if (!answer) return;
    if (answer.error) {
      toast.error(answer.error);
      return;
    }
    onSaved(next);
    setValue(next ?? "");
    toast.success(done);
  };

  const saveButton = (
    <Button
      size="sm"
      className="h-11 md:h-8"
      disabled={disabled || !canSave}
      onClick={saved ? undefined : () => void save(value, "Passphrase on. Add it to your app.")}
    >
      {busyWith === "save" ? "Saving…" : "Save"}
    </Button>
  );

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-label={`SRT passphrase of ${streamKey.label}`}
      className="bg-muted/50 space-y-3 rounded-lg p-4 outline-none"
    >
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
          Recommended. It encrypts your video, and an app then needs the passphrase as well as the key.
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
        <Button
          size="sm"
          variant="outline"
          className="h-11 md:h-8"
          disabled={disabled}
          onClick={() => setValue(generateSrtPassphrase())}
        >
          <KeyRound aria-hidden />
          Generate
        </Button>
        {saved ? (
          <ConfirmDialog
            trigger={saveButton}
            title="Change the passphrase?"
            description="A stream that uses the old one ends within about a minute."
            action="Change"
            onConfirm={() => void save(value, "Passphrase changed. Update your app.")}
          />
        ) : (
          saveButton
        )}
        {changed && (
          <Button size="sm" variant="ghost" className="h-11 md:h-8" disabled={busy} onClick={() => setValue(saved ?? "")}>
            Cancel
          </Button>
        )}
        {saved && (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="ghost" className="ml-auto h-11 md:h-8" disabled={disabled}>
                {busyWith === "off" ? "Turning off…" : "Turn off"}
              </Button>
            }
            title="Turn off the passphrase?"
            description="Your video is no longer encrypted, and an app only needs the stream key again. A stream that uses the passphrase ends within about a minute."
            action="Turn off"
            onConfirm={() => void save(null, "Passphrase off. Take it out of your app.")}
          />
        )}
      </div>

      <Disclosure question="Where does it go in my app?">
        <ul className="list-disc space-y-1 pl-5">
          <li>Larix, IRL Pro: the passphrase field of the connection.</li>
          <li>No passphrase field in your app? Leave the passphrase off for this key.</li>
          <li>After a change, your app may need one retry to connect.</li>
        </ul>
      </Disclosure>
    </section>
  );
}
