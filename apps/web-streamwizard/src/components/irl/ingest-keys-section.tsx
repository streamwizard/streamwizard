"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ChevronDown, Loader2, PowerOff, RefreshCw, ServerOff, Trash2 } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
} from "@repo/ui";
import { createIngestKey, deleteIngestKey, rotateIngestKey, sendIngestKeyDiscordDM } from "@/actions/irl/ingest-keys";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { CopyField, SecretField } from "./secret-field";
import { Confirm, SrtPassphrase } from "./srt-passphrase";
import { IngestAppGuide } from "./ingest-app-guide";

function formatLastUsed(value: string) {
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** SRT first (one connection), then SRTLA (bonded). Same for every key. */
function ingestUrls(host: string) {
  return [
    {
      id: "srt-url",
      label: "SRT URL",
      hint: "One connection. For Larix and IRL Pro.",
      value: `srt://${host}:8888`,
    },
    {
      id: "srtla-url",
      label: "SRTLA URL",
      hint: "Bonded: many connections at once. For IRL Pro, Belabox, Moblin and IRLToolkit.",
      value: `srtla://${host}:5000`,
    },
  ];
}

function OneFieldHelp({ host }: { host: string }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-sm underline-offset-4 hover:underline">
        App has only one field?
        <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="text-muted-foreground mt-2 space-y-1 text-sm">
        <p>Put the stream key in the URL:</p>
        <p className="font-mono break-all">srt://{host}:8888?streamid=&lt;stream key&gt;</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ServerCard({ ingestHost }: { ingestHost: string | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server URL</CardTitle>
        <CardDescription>The same for every key. Use the one your app supports.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!ingestHost ? (
          <Alert>
            <ServerOff />
            <AlertTitle>Stream server not set up yet</AlertTitle>
            <AlertDescription>The URLs show up here when the server is ready.</AlertDescription>
          </Alert>
        ) : (
          <>
            {ingestUrls(ingestHost).map(({ id, label, hint, value }) => (
              <div key={id} className="space-y-2">
                <Label htmlFor={id}>{label}</Label>
                <CopyField id={id} what={label} value={value} describedBy={`${id}-hint`} />
                <p id={`${id}-hint`} className="text-muted-foreground text-sm">
                  {hint}
                </p>
              </div>
            ))}
            <OneFieldHelp host={ingestHost} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function IngestKeysSection({
  initialKeys,
  ingestHost,
  canInteract = true,
  liveStats,
  liveAppNote,
  recentStreams,
}: {
  initialKeys: IngestStreamKey[];
  ingestHost: string | null;
  canInteract?: boolean;
  /** The incoming-stream status card. */
  liveStats?: ReactNode;
  /** The last few streams (server-rendered). */
  recentStreams?: ReactNode;
  /** "Streaming with the Live app?" note. */
  liveAppNote?: ReactNode;
}) {
  const [keys, setKeys] = useState<IngestStreamKey[]>(initialKeys);
  const [label, setLabel] = useState("");
  const [isPending, setIsPending] = useState(false);
  const [sendingDmId, setSendingDmId] = useState<string | null>(null);

  const hasActiveKey = keys.some((k) => k.is_active);
  const replaceKey = (saved: IngestStreamKey) => setKeys((prev) => prev.map((k) => (k.id === saved.id ? saved : k)));

  const handleCreate = async () => {
    setIsPending(true);
    const { data, error } = await createIngestKey(label);
    setIsPending(false);
    if (error || !data) {
      toast.error(error ?? "Couldn't create that key. Try again.");
      return;
    }
    setKeys((prev) => [data, ...prev]);
    setLabel("");
    toast.success("New stream key ready.");
  };

  const handleRotate = async (id: string) => {
    const { data, error } = await rotateIngestKey(id);
    if (error || !data) {
      toast.error(error ?? "Couldn't rotate that key.");
      return;
    }
    replaceKey(data);
    toast.success("Key rotated. The old key no longer works. Update your app.");
  };

  const handleDelete = async (id: string) => {
    const { error } = await deleteIngestKey(id);
    if (error) {
      toast.error(error);
      return;
    }
    setKeys((prev) => prev.filter((k) => k.id !== id));
    toast.success("Key deleted.");
  };

  const handleSendDm = async (id: string) => {
    setSendingDmId(id);
    const { error } = await sendIngestKeyDiscordDM(id);
    setSendingDmId(null);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success("Sent. Check your Discord DMs.");
  };

  const keyActions = (key: IngestStreamKey) => (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!canInteract || !key.is_active || sendingDmId === key.id}
        onClick={() => handleSendDm(key.id)}
      >
        {sendingDmId === key.id ? <Loader2 className="animate-spin" /> : <FaDiscord />}
        Send to Discord
      </Button>
      <Confirm
        trigger={
          <Button size="sm" variant="outline" disabled={!canInteract}>
            <RefreshCw />
            Rotate
          </Button>
        }
        title="Rotate this key?"
        description={`You get a new key. The old one stops working now, so update "${key.label}" in your app.`}
        action="Rotate"
        onConfirm={() => handleRotate(key.id)}
      />
      <Confirm
        trigger={
          <Button size="sm" variant="ghost" disabled={!canInteract}>
            <Trash2 />
            Delete
          </Button>
        }
        title="Delete this key?"
        description={`Any app using "${key.label}" stops working now. This can't be undone.`}
        action="Delete"
        onConfirm={() => handleDelete(key.id)}
      />
    </div>
  );

  const keyCard = (key: IngestStreamKey) => {
    const keyFieldId = `stream-key-${key.id}`;
    return (
      <Card key={key.id} role="region" aria-label={`Stream key ${key.label}`}>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {key.label}
            {!key.is_active && (
              <Badge variant="outline">
                <PowerOff aria-hidden />
                Turned off
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            {key.last_used_at ? `Last used ${formatLastUsed(key.last_used_at)}` : "Never used"}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 2xl:grid-cols-2 2xl:items-start">
          <div className="space-y-2">
            <Label htmlFor={keyFieldId}>Stream key</Label>
            <SecretField id={keyFieldId} what="Stream key" value={key.stream_key} describedBy={`${keyFieldId}-hint`} />
            <p id={`${keyFieldId}-hint`} className="text-muted-foreground text-sm">
              Some apps call it streamid.
            </p>
            <div className="pt-1">{keyActions(key)}</div>
          </div>
          <SrtPassphrase streamKey={key} canInteract={canInteract} onSaved={replaceKey} />
        </CardContent>
      </Card>
    );
  };

  const keysSection = (
    <section aria-labelledby="stream-keys-heading" className="space-y-4">
      <div className="space-y-1">
        <h2 id="stream-keys-heading" className="text-lg font-semibold">
          Your stream keys
        </h2>
        <p className="text-muted-foreground text-sm">Anyone with a key can stream as you. Don&apos;t share it.</p>
      </div>

      {!hasActiveKey && keys.length > 0 && (
        // Keys are turned off when a plan ends; a new key can't be made while one exists.
        <p className="text-muted-foreground text-sm">
          Your stream key is turned off. This happens when your plan ends.{" "}
          <Link href="/dashboard/upgrade?feature=cloud_obs" className="text-foreground underline underline-offset-4">
            See plans
          </Link>
        </p>
      )}

      {keys.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>No stream key yet</CardTitle>
            <CardDescription>Make one, then copy it into your app.</CardDescription>
          </CardHeader>
          <CardContent className="max-w-xl space-y-2">
            <Label htmlFor="key-label">Name</Label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                id="key-label"
                placeholder="For example: Belabox, phone, backup"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={isPending}
              />
              <Button onClick={handleCreate} disabled={!canInteract || isPending}>
                {isPending ? "Creating…" : "Create key"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {keys.map(keyCard)}
    </section>
  );

  const guide = ingestHost && <IngestAppGuide />;

  // Wide: a working column (incoming stream, keys, recent streams) and a rail
  // with what you copy once (server URL, app guide). Narrow: one column in task
  // order, set with `order`: the columns become `contents` so their cards
  // share the outer flex. Focus order follows the DOM (the wide order).
  return (
    <div className="flex flex-col gap-8 xl:grid xl:grid-cols-[minmax(0,1fr)_30rem] xl:items-start">
      <div className="contents xl:flex xl:flex-col xl:gap-8">
        <div className="order-4 xl:order-none">{liveStats}</div>
        <div className="order-2 xl:order-none">{keysSection}</div>
        <div className="order-5 xl:order-none">{recentStreams}</div>
      </div>
      <aside aria-label="Server and app setup" className="contents xl:flex xl:flex-col xl:gap-6">
        <div className="order-1 xl:order-none">
          <ServerCard ingestHost={ingestHost} />
        </div>
        {guide && <div className="order-3 xl:order-none">{guide}</div>}
        <div className="order-6 xl:order-none">{liveAppNote}</div>
      </aside>
    </div>
  );
}
