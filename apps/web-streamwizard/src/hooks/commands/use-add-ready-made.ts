"use client";

import { useState } from "react";
import { switchCommand } from "@/actions/commands/commands";
import { makeReadyMade } from "@/actions/commands/ready-made";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName } from "@/lib/commands/describe";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandTemplate } from "@/server/commands/load";

/** One that couldn't go on. `workflowId`: it was made, so its workflow says more. */
export type NotAdded = { name: string; error: string; workflowId?: string };

/** Adds ready-made commands and switches them on, one after the other. `adding` is the one it is at. */
export function useAddReadyMade() {
  const [adding, setAdding] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  const add = (templates: readonly CommandTemplate[], onDone: (failed: NotAdded[]) => void) =>
    startTransition(async () => {
      const failed: NotAdded[] = [];
      for (const { command, readyMade } of templates) {
        const name = shownName(command);
        setAdding(name);
        const result: { error: string | null; workflowId?: string } = readyMade
          ? await makeReadyMade({ id: readyMade.id, enabled: true, timeZone: browserTimeZone() })
          : await switchCommand({ builtin: command.builtin ?? "", enabled: true });
        if (result.error) failed.push({ name, error: result.error, workflowId: result.workflowId });
      }
      onDone(failed);
    });

  return { adding: pending ? adding : null, add };
}
