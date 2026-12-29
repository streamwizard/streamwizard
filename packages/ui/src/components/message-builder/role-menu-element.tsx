"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { MenuRole, RoleMenuElement as RoleMenu, VariableDefinition } from "@repo/discord-message";
import { emojiForDisplay } from "@repo/schemas/discord-emoji";
import { cn } from "../../lib/utils";
import { DISCORD } from "./discord-styles";
import { RichTextView } from "./rich-text-view";

interface RoleMenuElementProps {
  menu: RoleMenu;
  variables: VariableDefinition[];
  /** Its settings, for where there is no room next to the message. */
  panel?: React.ReactNode;
}

/** A dropdown as in Discord: a click shows what is in it. What it holds is changed in its settings. */
export function RoleMenuElement({ menu, variables, panel }: RoleMenuElementProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();

  return (
    <>
      <div className="max-w-[400px] text-sm">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
          className={cn("flex min-h-10 w-full items-center justify-between gap-2 border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-white/70", open ? "rounded-t-lg" : "rounded-lg")}
          style={{ backgroundColor: DISCORD.control, borderColor: DISCORD.line, color: DISCORD.muted }}
        >
          <span className="min-w-0 truncate">
            {/* Discord's own words, when there are none. */}
            {menu.placeholder.trim() ? <RichTextView text={menu.placeholder} variables={variables} plain /> : "Make a selection"}
          </span>
          <ChevronDown aria-hidden className={cn("size-5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
        <ul
          id={listId}
          hidden={!open}
          className="max-h-72 overflow-y-auto rounded-b-lg border border-t-0 [scrollbar-width:thin]"
          style={{ backgroundColor: DISCORD.embed, borderColor: DISCORD.line }}
        >
          {menu.roles.map((role) => (
            <MenuLine key={role.id} role={role} variables={variables} box={!menu.onlyOne} />
          ))}
        </ul>
      </div>
      {panel}
    </>
  );
}

/** `box`: Discord shows one where more can be picked. */
function MenuLine({ role, variables, box }: { role: MenuRole; variables: VariableDefinition[]; box: boolean }) {
  const emoji = emojiForDisplay(role.emoji);
  return (
    <li className="flex items-center gap-2 px-3 py-2">
      {emoji && (
        <span aria-hidden className="max-w-16 shrink-0 truncate text-lg leading-none">
          {emoji}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate font-medium", !role.label.trim() && "italic opacity-60")} style={{ color: DISCORD.text }}>
          {role.label.trim() ? <RichTextView text={role.label} variables={variables} plain /> : "No name"}
        </span>
        {role.description.trim() && (
          <span className="block truncate text-xs" style={{ color: DISCORD.muted }}>
            <RichTextView text={role.description} variables={variables} plain />
          </span>
        )}
      </span>
      {box && <span aria-hidden className="size-5 shrink-0 rounded border" style={{ borderColor: DISCORD.muted }} />}
    </li>
  );
}
