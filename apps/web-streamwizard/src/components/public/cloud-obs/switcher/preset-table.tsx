"use client";

import {
  AUTO_SWITCHER_PLACE_COPY,
  AUTO_SWITCHER_PLACE_PRESETS,
  AUTO_SWITCHER_PRESET_SETTINGS,
} from "@repo/schemas/auto-switcher/constants";
import { placeOf } from "@repo/schemas/auto-switcher/settings";
import { ALL_SETTINGS } from "@repo/obs-web/auto-switcher-settings-list";
import { useSwitcherDemo, useSwitcherViewport } from "@/components/public/cloud-obs/switcher/switcher-demo-store";

/*
 * The numbers of each place, read straight out of
 * @repo/schemas/auto-switcher/constants, with the labels of the product's own
 * "All values" list. The column headers are buttons: picking one retunes the
 * demo above, which is the point of printing the numbers at all.
 */

const UNIT: Record<string, string> = { seconds: "s", times: "times" };

function cell(value: number, unit: string, offAt?: number): string {
  if (offAt !== undefined && value === offAt) return "off";
  return `${value} ${UNIT[unit] ?? unit}`;
}

export function PresetTable() {
  const { place, setPlace } = useSwitcherDemo();
  const ref = useSwitcherViewport<HTMLDivElement>();
  const active = placeOf(place.preset, place.custom_settings);

  return (
    <div ref={ref}>
      <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-white/[0.03]">
        <table className="w-full min-w-[40rem] border-collapse text-sm">
          <caption className="sr-only">
            The four places of the auto switcher and the values each one sets. Pick a place to retune the demo.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="px-5 py-4 text-left font-normal text-muted-foreground">
                <span className="font-mono text-[10px] tracking-widest uppercase">Value</span>
              </th>
              {AUTO_SWITCHER_PLACE_PRESETS.map((option) => {
                const on = option === active;
                return (
                  <th key={option} scope="col" className="px-3 py-3 text-left align-bottom sm:px-5">
                    <button
                      type="button"
                      onClick={() => setPlace({ preset: option, custom_settings: place.custom_settings })}
                      aria-pressed={on}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                        on
                          ? "border-purple-400/50 bg-purple-400/10 text-purple-100"
                          : "border-transparent text-muted-foreground hover:border-white/[0.12] hover:text-foreground"
                      }`}
                    >
                      <span className="block text-sm font-semibold">{AUTO_SWITCHER_PLACE_COPY[option].title}</span>
                      <span className="mt-0.5 block text-[10px] font-normal tracking-wide">
                        {on ? "Running above" : AUTO_SWITCHER_PLACE_COPY[option].blurb}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {ALL_SETTINGS.map((row) => (
              <tr key={row.key} className="border-t border-white/[0.06]">
                <th scope="row" className="px-5 py-3 text-left text-sm font-normal text-muted-foreground">
                  {row.label}
                </th>
                {AUTO_SWITCHER_PLACE_PRESETS.map((option) => (
                  <td
                    key={option}
                    className={`px-3 py-3 font-mono text-xs tabular-nums sm:px-5 ${
                      option === active ? "bg-purple-400/[0.06] text-purple-100" : "text-foreground/80"
                    }`}
                  >
                    {cell(AUTO_SWITCHER_PRESET_SETTINGS[option][row.key], row.unit, row.offAt)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        {active
          ? `${AUTO_SWITCHER_PLACE_COPY[active].title}: ${AUTO_SWITCHER_PLACE_COPY[active].blurb.toLowerCase()}.`
          : "The demo above runs your own values now. Pick a place to go back."}
      </p>
    </div>
  );
}
