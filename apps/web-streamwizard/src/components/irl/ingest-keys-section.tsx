"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Copy, Loader2, RefreshCw, ServerOff, Trash2 } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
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
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
} from "@repo/ui";
import { createIngestKey, deleteIngestKey, rotateIngestKey, sendIngestKeyDiscordDM } from "@/actions/irl/ingest-keys";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { SrtPassphrase } from "./srt-passphrase";

async function copy(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}. Select it and copy it by hand.`);
  }
}

function formatLastUsed(value: string) {
  return new Date(value).toLocaleString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** SRT first (one connection), then SRTLA (bonded). Same for every key. */
function ingestUrls(host: string) {
  return [
    { id: "srt-url", label: "SRT URL", hint: "One connection. For Larix and OBS.", value: `srt://${host}:8888` },
    {
      id: "srtla-url",
      label: "SRTLA URL",
      hint: "Bonded: many connections at once. For Belabox, Moblin and IRLToolkit.",
      value: `srtla://${host}:5000`,
    },
  ];
}

export function IngestKeysSection({
  initialKeys,
  ingestHost,
  canInteract = true,
}: {
  initialKeys: IngestStreamKey[];
  ingestHost: string | null;
  canInteract?: boolean;
}) {
  const [keys, setKeys] = useState<IngestStreamKey[]>(initialKeys);
  const [label, setLabel] = useState("");
  const [isPending, setIsPending] = useState(false);
  const [sendingDmId, setSendingDmId] = useState<string | null>(null);

  const hasActiveKey = keys.some((k) => k.is_active);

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
    setKeys((prev) => prev.map((k) => (k.id === id ? data : k)));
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

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Other apps</CardTitle>
          <CardDescription>
            Larix, OBS, Belabox and other apps need a URL and a stream key. The URLs are the same for every key.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {!ingestHost && (
            <Alert>
              <ServerOff />
              <AlertTitle>Stream server not set up yet</AlertTitle>
              <AlertDescription>The URLs show up here when the server is ready.</AlertDescription>
            </Alert>
          )}
          {ingestHost && (
            <div className="space-y-4">
              {ingestUrls(ingestHost).map(({ id, label: fieldLabel, hint, value }) => (
                <div key={id} className="space-y-1.5">
                  <Label htmlFor={id}>{fieldLabel}</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id={id}
                      readOnly
                      value={value}
                      className="font-mono text-xs"
                      aria-describedby={`${id}-hint`}
                    />
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Copy ${fieldLabel}`}
                      onClick={() => copy(value, fieldLabel)}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                  <p id={`${id}-hint`} className="text-muted-foreground text-xs">
                    {hint}
                  </p>
                </div>
              ))}
              <p className="text-muted-foreground text-xs">
                App has only one field? Use <code>srt://{ingestHost}:8888?streamid=&lt;stream key&gt;</code>
              </p>
            </div>
          )}
          {hasActiveKey ? null : keys.length > 0 ? (
            // Keys are turned off when a plan ends; a new key can't be made while one exists.
            <p className="text-muted-foreground text-sm">
              Your stream key is turned off. This happens when your plan ends.{" "}
              <Link href="/dashboard/upgrade?feature=cloud_obs" className="text-foreground underline">
                See plans
              </Link>
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">No key yet. Make one to get your stream key.</p>
              <div className="flex items-center gap-2">
                <Input
                  id="key-label"
                  aria-label="Key name"
                  placeholder="Name (e.g. Belabox, phone, backup)"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  disabled={isPending}
                />
                <Button onClick={handleCreate} disabled={!canInteract || isPending}>
                  {isPending ? "Creating…" : "Create key"}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {keys.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Your keys</CardTitle>
            <CardDescription>
              Copy a key into your app. Some apps call it streamid. Don&apos;t share a key. Anyone with it can stream as
              you. Key leaked? Rotate it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {keys.map((key) => (
              <div key={key.id} className="space-y-3 rounded-lg border p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{key.label}</span>
                      {!key.is_active && <Badge variant="outline">Turned off</Badge>}
                    </div>
                    <p className="text-muted-foreground truncate text-xs">
                      Stream key <span className="font-mono">{key.stream_key.slice(0, 12)}…</span>
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {key.last_used_at ? `Last used ${formatLastUsed(key.last_used_at)}` : "Never used"}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Copy stream key ${key.label}`}
                      onClick={() => copy(key.stream_key, "Stream key")}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={!canInteract || !key.is_active || sendingDmId === key.id}
                      onClick={() => handleSendDm(key.id)}
                      title="Send to Discord"
                      aria-label={`Send ${key.label} to Discord`}
                    >
                      {sendingDmId === key.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <FaDiscord className="h-4 w-4" />
                      )}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={!canInteract}
                      aria-label={`Rotate ${key.label}`}
                      onClick={() => handleRotate(key.id)}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button size="icon" variant="ghost" disabled={!canInteract} aria-label={`Delete ${key.label}`}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete this key?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Any encoder using &quot;{key.label}&quot; stops working immediately. This can&apos;t be
                            undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Keep it</AlertDialogCancel>
                          <AlertDialogAction onClick={() => handleDelete(key.id)}>Delete</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
                <SrtPassphrase
                  streamKey={key}
                  canInteract={canInteract}
                  onSaved={(saved) => setKeys((prev) => prev.map((k) => (k.id === saved.id ? saved : k)))}
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </>
  );
}
