"use client";

import { toast } from "sonner";
import { Copy, KeyRound } from "lucide-react";
import { Badge, IconButton, Input } from "@repo/ui";

type IngestKeyFieldsProps = {
  /** Public ingest host. Without it only the stream ID row is shown. */
  host?: string;
  /** The key, right after it was created or rotated. We don't store it, so this is the only time it exists. */
  streamKey: string | null;
  /** The first characters of the key, to tell keys apart once the key itself is gone. */
  prefix: string;
};

function copy(value: string, what: string) {
  navigator.clipboard.writeText(value);
  toast.success(`${what} copied`);
}

function FieldRow({ label, value, copyable = true }: { label: string; value: string; copyable?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <Badge variant="secondary" className="w-24 justify-center">
        {label}
      </Badge>
      <Input readOnly aria-label={label} value={value} className="font-mono text-xs" />
      <IconButton label={`Copy ${label}`} variant="ghost" disabled={!copyable} onClick={() => copy(value, label)}>
        <Copy className="h-4 w-4" />
      </IconButton>
    </div>
  );
}

/** The SRT/SRTLA URLs and the stream ID, which is shown in full only right after it's made. */
export function IngestKeyFields({ host, streamKey, prefix }: IngestKeyFieldsProps) {
  return (
    <div className="space-y-3">
      {host && (
        <>
          <FieldRow label="SRT URL" value={`srt://${host}:8888`} />
          <FieldRow label="SRTLA URL" value={`srtla://${host}:5000`} />
        </>
      )}
      {streamKey ? (
        <>
          <FieldRow label="Stream ID" value={streamKey} />
          <p className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Copy your stream ID into your encoder now. We only keep a fingerprint of it, so this is the one
            time you&apos;ll see it.
          </p>
        </>
      ) : (
        <>
          <FieldRow label="Stream ID" value={`${prefix}…`} copyable={false} />
          <p className="text-muted-foreground text-xs">
            We don&apos;t keep your stream ID, only a fingerprint of it. Your encoder keeps working with the one it
            has. Lost it? Rotate the key and you&apos;ll get a new one.
          </p>
        </>
      )}
    </div>
  );
}
