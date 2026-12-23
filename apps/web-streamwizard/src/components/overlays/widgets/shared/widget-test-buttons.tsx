"use client";

import { useState } from "react";
import { Loader2, RotateCcw, type LucideIcon } from "lucide-react";
import { Button, Label } from "@repo/ui";
import type { DemoFireRequest } from "@/components/shared/demo/demo-fire";
import { useDemoFire } from "@/hooks/overlays/use-demo-fire";

export interface WidgetTest {
  label: string;
  icon: LucideIcon;
  /** The test event it sends. */
  request: DemoFireRequest;
}

interface WidgetTestButtonsProps {
  tests: readonly WidgetTest[];
  /** A test reached the canvas, so there is something to go back from. */
  testing: boolean;
  onReset: () => void;
  resetLabel: string;
}

/** The Test block of a widget panel: one button per test event, one at a time. */
export function WidgetTestButtons({ tests, testing, onReset, resetLabel }: WidgetTestButtonsProps) {
  const { fire } = useDemoFire();
  const [busy, setBusy] = useState<string | null>(null);

  async function send({ label, request }: WidgetTest) {
    setBusy(label);
    try {
      await fire(request);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <Label className="text-xs">Test</Label>
      <div className="grid grid-cols-2 gap-2">
        {tests.map((test) => (
          <Button key={test.label} variant="outline" size="sm" onClick={() => send(test)} disabled={!!busy}>
            {busy === test.label ? <Loader2 className="animate-spin" /> : <test.icon />}
            {test.label}
          </Button>
        ))}
      </div>
      {testing && (
        <Button variant="ghost" size="sm" className="w-full" onClick={onReset}>
          <RotateCcw />
          {resetLabel}
        </Button>
      )}
    </div>
  );
}
