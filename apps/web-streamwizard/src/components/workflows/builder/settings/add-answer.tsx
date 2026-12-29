"use client";

import { Button } from "@repo/ui";
import { commandAnswer } from "@repo/workflows/catalog/command";
import { defaultReply } from "@repo/workflows/catalog/discord-command";
import { lastSlot } from "@repo/workflows/definition/edit";
import { Reply } from "lucide-react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/** For a workflow that doesn't answer: what people in Discord see instead, and a way to change that. */
export function AddAnswer({ commandName }: { commandName: string }) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const insertAt = useWorkflowBuilderStore((s) => s.insertAt);
  // With more than one end, only the streamer knows where it goes.
  const slot = lastSlot(definition);
  return (
    <div className="bg-muted/50 space-y-3 rounded-lg border p-3 text-sm">
      <p>
        In Discord people only see: <span className="font-medium">{defaultReply(commandName)}</span>
      </p>
      {slot ? (
        <Button type="button" variant="outline" className="h-11 w-full md:h-9" onClick={() => insertAt(slot, commandAnswer.type)}>
          <Reply aria-hidden /> Add your own answer
        </Button>
      ) : (
        <p className="text-muted-foreground">Want your own answer? Add the step &quot;{commandAnswer.label}&quot;.</p>
      )}
    </div>
  );
}
