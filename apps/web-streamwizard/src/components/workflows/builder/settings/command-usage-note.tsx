"use client";

import type { CommandUsage } from "@/lib/workflows/discord-choices";
import { useBuilderOptions } from "../builder-options";
import { useBuilderStatus } from "../builder-status";
import { Notice } from "./discord-pickers";

/** The count, and what to do when there is no room for this command. */
function usageText({ others, max }: CommandUsage, enabled: boolean): { count: string; full: string | null } {
  if (max === 0) return { count: "Your plan has no slash commands.", full: null };
  const used = others.length + (enabled ? 1 : 0);
  const count = `${used} of ${max} slash ${max === 1 ? "command" : "commands"} in use.`;
  if (others.length < max) return { count: enabled ? count : `${count} This one counts once the workflow is on.`, full: null };
  const names = [...new Set(others)].map((name) => `/${name}`).join(", ");
  return {
    count: `${count} Your other workflows have ${names}.`,
    full: enabled
      ? "There's no room for this one, so saving switches this workflow off. Switch off or delete another one with a command first."
      : "There's no room for this one. To switch this workflow on, switch off or delete another one with a command first.",
  };
}

/** How many slash commands are in use, under the name of the command. */
export function CommandUsageNote({ hasIssue }: { hasIssue: boolean }) {
  const { commands, plan } = useBuilderOptions();
  const { enabled } = useBuilderStatus();
  // Without the bot's invite the step itself says so.
  if (!plan.products.includes("discord_bot")) return null;
  if (!commands) return <Notice>We can&apos;t count your slash commands right now. Reload the page in a minute.</Notice>;
  const { count, full } = usageText(commands, enabled);
  return (
    <>
      <Notice>{count}</Notice>
      {full && !hasIssue && (
        <p className="text-xs text-amber-600" data-record="true">
          {full}
        </p>
      )}
    </>
  );
}
