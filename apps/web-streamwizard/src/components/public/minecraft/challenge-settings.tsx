import { ArrowUpRight } from "lucide-react";
import type { ChallengeSetting } from "@repo/cms";
import {
  categoryLabel,
  settingCommand,
  settingExample,
  type SettingGroup,
} from "@/lib/minecraft/commands";
import { cn } from "@/lib/utils";
import { CommandText } from "./command-text";
import { CopyCommandButton } from "./copy-command-button";
import { InlineCode } from "./inline-code";
import { SettingsTabs } from "./settings-tabs";
import { PURPLE_INK, TEXT_LINK } from "./styles";

// Every setting from the README, one category at a time. One line up top
// shows how /challenge set works; each row then has the name (with a copy
// button for its /challenge set line), the default and what it does. A phone
// gets stacked rows instead of a table that scrolls sideways.

const SET_PATTERN = "/challenge set <category> <setting> <value>";

const CELL = "md:border-t md:border-foreground/[0.06] md:px-4 md:py-3 md:align-top md:[tr:first-child>&]:border-t-0";
const HEAD = "px-4 py-2.5 text-left text-xs font-medium text-muted-foreground";

function SettingRow({ setting }: { setting: ChallengeSetting }) {
  const showKey = setting.config_key && setting.config_key !== setting.name;
  return (
    <tr className="max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:border-t max-md:border-foreground/[0.06] max-md:px-4 max-md:py-3 max-md:first:border-t-0">
      <th scope="row" className={cn(CELL, "text-left font-normal")}>
        <div className="flex items-center gap-1">
          <code className="font-mono text-[0.8125rem] font-medium text-foreground [overflow-wrap:anywhere]">
            {setting.name}
          </code>
          <CopyCommandButton command={settingCommand(setting)} className="size-7 [&_svg]:size-3.5" />
        </div>
        {showKey && (
          <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">config: {setting.config_key}</p>
        )}
      </th>
      <td className={cn(CELL, "font-mono text-[0.8125rem] leading-7 max-md:text-right", PURPLE_INK)}>
        <span className="font-sans text-xs text-muted-foreground md:hidden">Default </span>
        <span className="[overflow-wrap:anywhere]">
          <InlineCode text={setting.default || "none"} codeClassName="bg-transparent p-0 text-[1em] text-inherit" />
        </span>
      </td>
      <td className={cn(CELL, "leading-6 text-muted-foreground max-md:col-span-2 md:pt-3.5")}>
        <InlineCode text={setting.description} />
      </td>
    </tr>
  );
}

function SettingTable({ settings, label }: { settings: ChallengeSetting[]; label: string }) {
  return (
    <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-xl border border-foreground/[0.08] bg-foreground/[0.02] text-sm max-md:block md:table-fixed">
      <caption className="sr-only">{label} settings</caption>
      <colgroup>
        <col className="md:w-[17.5rem]" />
        <col className="md:w-[7.5rem]" />
        <col />
      </colgroup>
      <thead className="max-md:hidden">
        <tr className="bg-foreground/[0.02]">
          {["Setting", "Default", "What it does"].map((heading) => (
            <th key={heading} scope="col" className={cn(HEAD, "border-b border-foreground/[0.08]")}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-md:block">
        {settings.map((setting) => (
          <SettingRow key={`${setting.category}.${setting.name}`} setting={setting} />
        ))}
      </tbody>
    </table>
  );
}

function HowToSet({ example }: { example: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-dashed border-foreground/[0.14] bg-foreground/[0.02] px-4 py-3">
      <CommandText command={SET_PATTERN} argClassName={PURPLE_INK} className="text-sm leading-6" />
      {example && (
        <p className="ml-auto text-xs text-muted-foreground max-md:hidden">
          For example <code className="font-mono">{example}</code>
        </p>
      )}
    </div>
  );
}

export function ChallengeSettings({ groups, sourceUrl }: { groups: SettingGroup[]; sourceUrl: string | null }) {
  const first = groups[0]?.settings[0];
  return (
    <div>
      <p className="max-w-2xl text-muted-foreground">
        <InlineCode text="Change any setting in game. It saves to `config.yml` and works right away." />
      </p>
      <div className="mt-6">
        <HowToSet example={first ? settingExample(first) : null} />
      </div>
      <div className="mt-5">
        {groups.length === 1 ? (
          <SettingTable settings={groups[0]!.settings} label={categoryLabel(groups[0]!.category)} />
        ) : (
          <SettingsTabs
            label="Setting categories"
            tabs={groups.map((group) => ({
              value: group.category,
              label: categoryLabel(group.category),
              count: group.settings.length,
              panel: <SettingTable settings={group.settings} label={categoryLabel(group.category)} />,
            }))}
          />
        )}
      </div>
      {sourceUrl && (
        <p className="mt-4 text-sm text-muted-foreground">
          Want the details?{" "}
          <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
            Read the README on GitHub
            <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </p>
      )}
    </div>
  );
}
