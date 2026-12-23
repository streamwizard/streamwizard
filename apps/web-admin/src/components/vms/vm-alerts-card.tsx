"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Label, Switch } from "@repo/ui";
import { setVmAlerts } from "@/actions/vms/alerts";
import { useActionTransition } from "@/hooks/use-action-transition";
import { guardRequest } from "@/lib/actions/guard-request";

interface VmAlertRuleOption {
  id: string;
  title: string;
  description: string;
}

interface VmAlertSwitchesProps {
  host: string;
  vmid: number;
  rules: readonly VmAlertRuleOption[];
  initialEnabled: string[];
}

/** The VM's alerts. Without the saved list there are no switches: a flip saves the whole list. */
export function VmAlertsCard({ initialEnabled, ...props }: Omit<VmAlertSwitchesProps, "initialEnabled"> & { initialEnabled: string[] | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Alerts</CardTitle>
        <CardDescription>
          Off by default. Thresholds are on the{" "}
          <Link href="/alerts/rules" className="underline underline-offset-4">
            Rules
          </Link>{" "}
          page. Host alerts (unreachable, public IP changed) are always on.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {initialEnabled ? (
          <VmAlertSwitches {...props} initialEnabled={initialEnabled} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Couldn&apos;t load which alerts are on, so you can&apos;t change them right now. This page keeps trying.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** One switch per vm.* rule; each flip saves the whole list right away. */
function VmAlertSwitches({ host, vmid, rules, initialEnabled }: VmAlertSwitchesProps) {
  const [enabled, setEnabled] = useState(() => new Set(initialEnabled));
  const [pending, startSave] = useActionTransition();

  const toggle = (id: string, on: boolean) => {
    const previous = enabled;
    const next = new Set(previous);
    if (on) next.add(id);
    else next.delete(id);
    setEnabled(next);
    startSave(async () => {
      const result = await guardRequest(() => setVmAlerts(host, vmid, [...next]));
      if (result && !result.error) return;
      setEnabled(previous);
      if (result?.error) toast.error(result.error);
    });
  };

  return (
    <>
      {rules.map((rule) => {
        const id = `vm-alert-${rule.id}`;
        return (
          <div key={rule.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <Label htmlFor={id} className="font-medium">
                {rule.title}
              </Label>
              <p className="text-xs text-muted-foreground">{rule.description}</p>
            </div>
            {/* The switch is 18px tall; the label around it is the 44px tap target. */}
            <label htmlFor={id} className="-my-2 flex h-11 w-12 shrink-0 cursor-pointer items-center justify-end">
              <Switch id={id} checked={enabled.has(rule.id)} onCheckedChange={(on) => toggle(rule.id, on)} disabled={pending} />
            </label>
          </div>
        );
      })}
    </>
  );
}
