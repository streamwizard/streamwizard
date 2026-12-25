"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from "@repo/ui";

interface CreateKeyCardProps {
  canInteract: boolean;
  /** Settles when the key is there or was refused. */
  onCreate: (label: string) => Promise<void>;
}

/** For someone without a stream key: give it a name and make it. */
export function CreateKeyCard({ canInteract, onCreate }: CreateKeyCardProps) {
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    await onCreate(label);
    setCreating(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>No stream key yet</CardTitle>
        <CardDescription>Make one, then copy it into your app. You only see the key once.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={create} className="max-w-xl space-y-2">
          <Label htmlFor="key-label">Name</Label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input
              id="key-label"
              placeholder="For example: BELABOX, phone, backup"
              className="h-11 md:h-9"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              disabled={!canInteract || creating}
            />
            <Button type="submit" className="h-11 md:h-9" disabled={!canInteract || creating}>
              {creating ? "Creating…" : "Create key"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
