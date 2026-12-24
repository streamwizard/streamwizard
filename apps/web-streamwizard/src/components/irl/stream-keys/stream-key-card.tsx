"use client";

import type { ReactNode } from "react";
import { PowerOff, RefreshCw, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { ConfirmDialog } from "./confirm-dialog";
import { StreamKeyField } from "./stream-key-field";

interface StreamKeyCardProps {
  streamKey: IngestStreamKey;
  /** The key itself, while this visit still has it. */
  revealed: string | null;
  canInteract: boolean;
  onRotate: () => void;
  onDelete: () => void;
  /** The key's SRT passphrase panel. */
  passphrase: ReactNode;
}

export function StreamKeyCard({ streamKey, revealed, canInteract, onRotate, onDelete, passphrase }: StreamKeyCardProps) {
  return (
    <Card role="region" aria-label={`Stream key ${streamKey.label}`}>
      <CardHeader>
        <CardTitle className="flex min-w-0 flex-wrap items-center gap-2 leading-tight [overflow-wrap:anywhere]">
          {streamKey.label}
          {!streamKey.is_active && (
            <Badge variant="outline">
              <PowerOff aria-hidden />
              Turned off
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          {streamKey.last_used_at ? (
            <>
              Last used <LocalDateTime iso={streamKey.last_used_at} withYear />
            </>
          ) : (
            "Never used"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 2xl:grid-cols-2 2xl:items-start">
        <div className="space-y-4">
          <StreamKeyField
            id={`stream-key-${streamKey.id}`}
            streamKey={revealed}
            prefix={streamKey.stream_key_prefix}
            turnedOff={!streamKey.is_active}
          />
          <div className="flex flex-wrap gap-2">
            {/* Rotating doesn't turn a key on, so the new one wouldn't work either. */}
            {streamKey.is_active && (
              <ConfirmDialog
                trigger={
                  <Button size="sm" variant="outline" className="h-11 md:h-8" disabled={!canInteract}>
                    <RefreshCw aria-hidden />
                    Rotate
                  </Button>
                }
                title="Rotate this key?"
                description={`You get a new key. The old one stops working right away, so update "${streamKey.label}" in your app.`}
                action="Rotate"
                onConfirm={onRotate}
              />
            )}
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="ghost" className="h-11 md:h-8" disabled={!canInteract}>
                  <Trash2 aria-hidden />
                  Delete
                </Button>
              }
              title="Delete this key?"
              description={`Any app that uses "${streamKey.label}" stops working right away. This can't be undone.`}
              action="Delete"
              onConfirm={onDelete}
            />
          </div>
        </div>
        {passphrase}
      </CardContent>
    </Card>
  );
}
