import { toast } from "sonner";
import { saveCommand } from "@/actions/commands/commands";
import { requestOrFail } from "@/lib/actions/guard-request";
import { fromDraft } from "@/lib/commands/draft";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { unsavedCommands } from "@/lib/workflows/command-edits";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

/** Saves the commands somebody changed in the editor. False when one couldn't be: the panel opens at what is wrong with it. */
export async function saveCommands(): Promise<boolean> {
  const { commandSaved, commandRefused } = useWorkflowBuilderStore.getState();
  let allSaved = true;
  // One at a time: two that swap names have to follow each other.
  for (const [key, { id: commandId, draft }] of unsavedCommands(useWorkflowBuilderStore.getState())) {
    const { command, errors } = fromDraft(draft);
    if (!command) {
      allSaved = false;
      commandRefused(key, errors);
      toast.error(Object.values(errors)[0] ?? "Check your command.");
      continue;
    }
    const { id, error } = await requestOrFail(
      () => saveCommand({ id: commandId, command, timeZone: browserTimeZone() }),
      (error): Awaited<ReturnType<typeof saveCommand>> => ({ success: false, error }),
      `Couldn't save !${command.names[0]}: StreamWizard didn't answer. Check your connection and save again.`,
    );
    if (id) {
      commandSaved(key, id, draft);
      continue;
    }
    allSaved = false;
    const problem = error ?? "Couldn't save your command. Try again in a minute.";
    commandRefused(key, { form: problem });
    toast.error(problem);
  }
  return allSaved;
}
