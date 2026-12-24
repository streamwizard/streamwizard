"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { createIngestKey, deleteIngestKey, rotateIngestKey } from "@/actions/irl/ingest-keys";
import { guardRequest } from "@/lib/actions/guard-request";
import type { IngestStreamKey, RevealedIngestKey } from "@repo/supabase/queries/ingest/ingest";
import { AppGuide } from "./app-guide";
import { CreateKeyCard } from "./create-key-card";
import { ServerCard } from "./server-card";
import { SrtPassphrasePanel } from "./srt-passphrase-panel";
import { StreamKeyCard } from "./stream-key-card";

/** Drops the plaintext so it doesn't stay in list state longer than the reveal. */
function withoutKey({ stream_key: _key, ...key }: RevealedIngestKey): IngestStreamKey {
  return key;
}

interface StreamKeysSectionProps {
  initialKeys: IngestStreamKey[];
  /** By key id. Null when they couldn't be read. */
  initialPassphrases: Record<string, string> | null;
  ingestHost: string | null;
  canInteract?: boolean;
  /** The card with the incoming stream. */
  liveStats?: ReactNode;
  /** The card with the last few streams. */
  recentStreams?: ReactNode;
}

export function StreamKeysSection({
  initialKeys,
  initialPassphrases,
  ingestHost,
  canInteract = true,
  liveStats,
  recentStreams,
}: StreamKeysSectionProps) {
  const [keys, setKeys] = useState<IngestStreamKey[]>(initialKeys);
  const [passphrases, setPassphrases] = useState(initialPassphrases);
  // The plaintext of a key created or rotated in this visit. The server keeps
  // only its hash, so after a reload this is gone for good.
  const [revealed, setRevealed] = useState<{ id: string; streamKey: string } | null>(null);
  const revealedKeyOf = (id: string) => (revealed?.id === id ? revealed.streamKey : null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // What the reader just used is gone after creating or deleting, so the
  // keyboard goes on from the heading above it.
  const focusHeading = () => requestAnimationFrame(() => headingRef.current?.focus());

  const handleCreate = async (label: string) => {
    const answer = await guardRequest(() => createIngestKey(label));
    if (!answer) return;
    if (answer.error || !answer.data) {
      toast.error(answer.error ?? "Couldn't create your stream key. Try again?");
      return;
    }
    const key = answer.data;
    setKeys((prev) => [withoutKey(key), ...prev]);
    setRevealed({ id: key.id, streamKey: key.stream_key });
    toast.success("Your stream key is ready. Copy it into your app now, you only see it once.");
    focusHeading();
  };

  const handleRotate = async (id: string) => {
    const answer = await guardRequest(() => rotateIngestKey(id));
    if (!answer) return;
    if (answer.error || !answer.data) {
      toast.error(answer.error ?? "Couldn't rotate your stream key. Try again?");
      return;
    }
    const key = answer.data;
    setKeys((prev) => prev.map((old) => (old.id === id ? withoutKey(key) : old)));
    setRevealed({ id: key.id, streamKey: key.stream_key });
    toast.success("Key rotated. The old one no longer works, so copy the new one into your app now.");
  };

  const handleDelete = async (id: string) => {
    const answer = await guardRequest(() => deleteIngestKey(id));
    if (!answer) return;
    if (answer.error) {
      toast.error(answer.error);
      return;
    }
    setKeys((prev) => prev.filter((key) => key.id !== id));
    toast.success("Key deleted.");
    focusHeading();
  };

  const savePassphrase = (id: string, passphrase: string | null) =>
    setPassphrases((prev) => {
      const next = { ...prev };
      if (passphrase === null) delete next[id];
      else next[id] = passphrase;
      return next;
    });

  const keyList = (
    <section aria-labelledby="stream-keys-heading" className="space-y-4">
      <div className="space-y-1">
        <h2 id="stream-keys-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-none">
          Your stream keys
        </h2>
        <p className="text-muted-foreground text-sm">Anyone with a key can stream as you. Don&apos;t share it.</p>
      </div>

      {keys.length > 0 && !keys.some((key) => key.is_active) && (
        <p className="text-muted-foreground text-sm">
          Your stream key is turned off.{" "}
          <Link href="/contact" className="text-foreground underline underline-offset-4">
            Tell us
          </Link>{" "}
          and we&apos;ll turn it on again.
        </p>
      )}

      {keys.length === 0 && <CreateKeyCard canInteract={canInteract} onCreate={handleCreate} />}

      {keys.map((key) => (
        <StreamKeyCard
          key={key.id}
          streamKey={key}
          revealed={revealedKeyOf(key.id)}
          canInteract={canInteract}
          onRotate={() => void handleRotate(key.id)}
          onDelete={() => void handleDelete(key.id)}
          passphrase={
            passphrases ? (
              <SrtPassphrasePanel
                streamKey={key}
                revealedKey={revealedKeyOf(key.id)}
                saved={passphrases[key.id] ?? null}
                canInteract={canInteract}
                onSaved={(passphrase) => savePassphrase(key.id, passphrase)}
              />
            ) : (
              <p className="bg-muted/50 text-muted-foreground rounded-lg p-4 text-sm">
                Couldn&apos;t load the SRT passphrase. Refresh the page to try again.
              </p>
            )
          }
        />
      ))}
    </section>
  );

  // Narrow: one column. Wide: a working column (incoming stream, keys, recent
  // streams) and a rail (server URL, app guide), read row by row, so the tab
  // order is the same in both. The spans keep either column from leaving gaps:
  //   row 1: incoming | server   row 2: keys, recent | server   row 3: keys, recent | guide
  // Row 3 is 1fr so the taller column's extra height lands there, not in row 2.
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_30rem] xl:grid-rows-[auto_auto_1fr] xl:items-start">
      <div className="xl:col-start-1 xl:row-start-1">{liveStats}</div>
      <div className="xl:col-start-2 xl:row-span-2 xl:row-start-1">
        <ServerCard ingestHost={ingestHost} />
      </div>
      <div className="space-y-8 xl:col-start-1 xl:row-span-2 xl:row-start-2">
        {keyList}
        {recentStreams}
      </div>
      {ingestHost && (
        <div className="xl:col-start-2 xl:row-start-3">
          <AppGuide />
        </div>
      )}
    </div>
  );
}
