"use client";

import { Badge } from "@repo/ui";
import { SettingSection } from "@repo/obs-web/setting-row";
import { FrozenTime, PlaceCards } from "@repo/obs-web/auto-switcher-place";
import { SwitcherStatusStrip } from "@/components/shared/obs/switcher-status-strip";
import { useSwitcherDemo, useSwitcherViewport } from "@/components/public/cloud-obs/switcher/switcher-demo-store";

/*
 * The deck's Switcher tab, drawn in a phone frame and wired to the same store
 * as the flow diagram above it: pick a place or change the frozen time here
 * and the demo follows. The place cards, the frozen time and the status strip
 * are the deck's own components, so what a visitor taps here is what they get
 * after logging in.
 */

export function DeckSwitcherMock() {
  const { place, setPlace, status } = useSwitcherDemo();
  const ref = useSwitcherViewport<HTMLDivElement>();

  return (
    <div
      ref={ref}
      className="w-full max-w-[300px] rounded-[2rem] border border-white/[0.1] bg-white/[0.03] p-2 shadow-[0_16px_48px_-16px_rgba(158,122,255,0.25)]"
    >
      <div
        role="group"
        aria-label="The deck's Switcher tab, wired to the demo above: a place or a frozen time picked here retunes it"
        className="flex flex-col overflow-hidden rounded-[1.5rem] bg-background"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-5 pb-3">
          <h3 className="text-lg font-semibold">Switcher</h3>
          <Badge variant="default" className="gap-1.5">
            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-green-400 motion-reduce:animate-none" />
            OBS Connected
          </Badge>
        </div>

        <div className="space-y-5 px-4 pb-5">
          <SwitcherStatusStrip status={status} enabled />
          <SettingSection title="Where are you streaming?" description="Scenes and everything else stay on the dashboard.">
            <PlaceCards value={place} compact onChange={setPlace} />
            <FrozenTime value={place} onChange={setPlace} />
          </SettingSection>
        </div>
      </div>
    </div>
  );
}
