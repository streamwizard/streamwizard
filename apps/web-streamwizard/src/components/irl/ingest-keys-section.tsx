"use client";

import { useState } from "react";
import { toast } from "sonner";
import { RefreshCw, Trash2 } from "lucide-react";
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
import { createIngestKey, deleteIngestKey, rotateIngestKey } from "@/actions/irl/ingest-keys";
import { IngestKeyFields } from "@/components/irl/ingest-key-fields";
import type { IngestStreamKey, RevealedIngestKey } from "@repo/supabase/queries/ingest/ingest";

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

/** Drops the plaintext so it doesn't stay in list state longer than the reveal. */
function withoutKey({ stream_key: _key, ...key }: RevealedIngestKey): IngestStreamKey {
  return key;
}

export function IngestKeysSection({
  initialKeys,
  ingestHost,
  canInteract = true,
}: {
  initialKeys: IngestStreamKey[];
  ingestHost: string;
  canInteract?: boolean;
}) {
  const [keys, setKeys] = useState<IngestStreamKey[]>(initialKeys);
  const [label, setLabel] = useState("");
  const [isPending, setIsPending] = useState(false);
  // The plaintext of a key created or rotated in this visit. The server keeps
  // only its hash, so after a reload this is gone for good.
  const [revealed, setRevealed] = useState<{ id: string; streamKey: string } | null>(null);

  const activeKey = keys[0];

  const handleCreate = async () => {
    setIsPending(true);
    const { data, error } = await createIngestKey(label);
    setIsPending(false);
    if (error || !data) {
      toast.error(error ?? "Couldn't create that key. Try again.");
      return;
    }
    setKeys((prev) => [withoutKey(data), ...prev]);
    setRevealed({ id: data.id, streamKey: data.stream_key });
    setLabel("");
    toast.success("New ingest key ready. Copy it into your encoder now, it's only shown once.");
  };

  const handleRotate = async (id: string) => {
    const { data, error } = await rotateIngestKey(id);
    if (error || !data) {
      toast.error(error ?? "Couldn't rotate that key.");
      return;
    }
    setKeys((prev) => prev.map((k) => (k.id === id ? withoutKey(data) : k)));
    setRevealed({ id: data.id, streamKey: data.stream_key });
    toast.success("Key rotated. The old one stops working now, so update your encoder.");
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

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Stream ingest</CardTitle>
          <CardDescription>
            Push your IRL feed to StreamWizard over SRT or SRTLA. Your stream key is the
            password — anyone who has it can stream as you, so treat it like one.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {activeKey ? (
            <div className="space-y-3">
              <Label>Your ingest settings</Label>
              <IngestKeyFields
                host={ingestHost}
                streamKey={revealed?.id === activeKey.id ? revealed.streamKey : null}
                prefix={activeKey.stream_key_prefix}
              />
              <p className="text-muted-foreground text-xs">
                Most encoders have separate fields for the URL and the stream ID. Paste the stream
                ID into <code>streamid</code>. Got one that only takes a single line? Use{" "}
                <code>srt://{ingestHost}:8888?streamid=&lt;stream ID&gt;</code>. Bonded setups
                (Belabox, IRLToolkit, Moblin) use the SRTLA URL.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                No key yet. Create one and you&apos;ll get your ingest URLs.
              </p>
              <div className="flex items-center gap-2">
                <Input
                  id="key-label"
                  placeholder="Label (e.g. Belabox, phone, backup)"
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
              Rotate a key if it leaks or you&apos;ve lost it. Delete one you&apos;re done with.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {keys.map((key) => (
              <div
                key={key.id}
                className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{key.label}</span>
                    {!key.is_active && <Badge variant="outline">disabled</Badge>}
                  </div>
                  <p className="text-muted-foreground truncate font-mono text-xs">
                    {key.stream_key_prefix}…
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {key.last_used_at ? `Last used ${formatLastUsed(key.last_used_at)}` : "Never used"}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={!canInteract}
                    onClick={() => handleRotate(key.id)}
                    title="Rotate key"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="icon" variant="ghost" disabled={!canInteract}>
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
            ))}
          </CardContent>
        </Card>
      )}
    </>
  );
}
