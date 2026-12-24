import { KeyRound } from "lucide-react";
import { Input, Label } from "@repo/ui";
import { SecretField } from "./secret-field";

interface StreamKeyFieldProps {
  id: string;
  /** The key, right after it was created or rotated. We don't store it, so this is the only time it exists. */
  streamKey: string | null;
  /** The first characters of the key, to tell keys apart once the key itself is gone. */
  prefix: string;
  /** No app can connect with it. */
  turnedOff?: boolean;
}

/** A stream key: to show and copy right after it was made, only its first characters after that. */
export function StreamKeyField({ id, streamKey, prefix, turnedOff = false }: StreamKeyFieldProps) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Stream key</Label>
      {streamKey ? (
        <>
          <SecretField id={id} what="Stream key" value={streamKey} describedBy={hintId} />
          <p id={hintId} className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden />
            Copy your stream key into your app now. We only keep a fingerprint of it, so this is the one time you can
            see it. Some apps call it streamid.
          </p>
        </>
      ) : (
        <>
          <Input id={id} readOnly value={`${prefix}…`} aria-describedby={hintId} className="h-11 font-mono text-sm md:h-9" />
          <p id={hintId} className="text-muted-foreground text-sm">
            We don&apos;t keep your key, only a fingerprint of it.{" "}
            {turnedOff
              ? "It's turned off, so no app can connect with it."
              : "Your app keeps working with the one it has. Lost it? Rotate the key and you get a new one."}
          </p>
        </>
      )}
    </div>
  );
}
