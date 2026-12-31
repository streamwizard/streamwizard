"use client";

import { Label } from "@repo/ui";
import { workflowTimeZone } from "@repo/workflows/definition/time-zone";
import { useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { timeZoneOptions } from "./schedule-value";

/** The workflow's timezone, set on its trigger. A trigger with a schedule brings its own, which then counts for the whole workflow. */
export function TimeZoneField({ id }: { id: string }) {
  const timeZone = useWorkflowBuilderStore((s) => workflowTimeZone(s.definition));
  const setTimeZone = useWorkflowBuilderStore((s) => s.setTimeZone);
  const zones = useMemo(() => timeZoneOptions(timeZone), [timeZone]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} data-record="true">
        Timezone
      </Label>
      <OptionPicker id={id} value={timeZone} options={zones} onChange={setTimeZone} />
      <p className="text-muted-foreground text-xs" data-record="true">
        For the time, date and day of the week in this workflow&apos;s texts and checks.
      </p>
    </div>
  );
}
