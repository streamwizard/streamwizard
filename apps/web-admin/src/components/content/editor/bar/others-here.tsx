"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@repo/ui";
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarImage } from "@repo/ui/components/ui/avatar";
import { PersonName } from "@/components/content/person-name";
import { useMentionableAdmins } from "@/hooks/use-mentionable-admins";
import { describeOthers } from "@/lib/cms/presence/others-here";
import { PEOPLE_SLOT } from "@/lib/nav/people-slot";
import { useOthersHere } from "@/providers/post-presence";

const MAX_FACES = 3;
/** A phone has room for one face. The list has the others. */
const NO_ROOM = "max-md:hidden";
const EDITING_TOAST = "cms-others-editing";

/** Only for what is never in the page the server sends: that has no header to look for. */
function inPlace(shown: ReactNode, focused: boolean) {
  const header = focused ? null : document.getElementById(PEOPLE_SLOT);
  return header ? createPortal(shown, header) : shown;
}

/**
 * The other admins who have this post open, by name, and which of them are
 * typing. The names come from the server: the channel only says which account.
 * Nothing at all when there is nobody, or when that can't be known.
 *
 * In the page's header, where nothing moves when someone comes or goes. Focus
 * mode hides that, and has a bar of a fixed height instead.
 */
export function OthersHere({ focused }: { focused: boolean }) {
  const { people, known } = useOthersHere();
  const { admins, asked } = useMentionableAdmins(people.length > 0);
  const others = people
    .map(({ id, editing }) => {
      const admin = admins.find((one) => one.id === id);
      return { id, editing, name: admin?.name ?? "An admin", avatarUrl: admin?.avatarUrl ?? null };
    })
    .sort((a, b) => Number(b.editing) - Number(a.editing) || a.name.localeCompare(b.name));

  // Said once for each visit. Typing stops and starts again all the time.
  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const id of announced.current) if (!others.some((one) => one.id === id)) announced.current.delete(id);
    if (!asked) return;
    const started = others.filter(({ id, editing }) => editing && !announced.current.has(id));
    if (started.length === 0) return;
    for (const { id } of started) announced.current.add(id);
    toast(`${describeOthers(started).replace(/ editing$/, " editing this post too")}.`, { id: EDITING_TOAST });
  });

  if (others.length === 0 || !asked) return null;
  // They may still be there, and may not: this doesn't guess.
  if (!known) return inPlace(<span className={`text-xs text-muted-foreground ${NO_ROOM}`}>Can&apos;t see who else is here</span>, focused);

  const summary = describeOthers(others);
  const extra = others.length - MAX_FACES;
  return inPlace(
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-11 min-w-0 shrink gap-1.5 rounded-full px-1.5 text-xs md:h-8"
          aria-label={`${summary}. Who else is here`}
          title={summary}
        >
          <AvatarGroup aria-hidden>
            {others.slice(0, MAX_FACES).map(({ id, name, avatarUrl }, place) => (
              <Avatar key={id} size="sm" className={place > 0 ? NO_ROOM : undefined}>
                {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
                <AvatarFallback>{name.charAt(0).toUpperCase()}</AvatarFallback>
              </Avatar>
            ))}
            {extra > 0 && <AvatarGroupCount className={`text-xs ${NO_ROOM}`}>+{extra}</AvatarGroupCount>}
          </AvatarGroup>
          {others[0]!.editing && <Pencil className="size-3.5" aria-hidden />}
          <span className="max-w-60 truncate max-lg:hidden max-xl:group-data-focused/bar:hidden">{summary}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 text-sm">
        <p className="font-medium">Also in this post</p>
        <ul className="max-h-60 space-y-2 overflow-y-auto">
          {others.map(({ id, editing, ...person }) => (
            <li key={id} className="flex items-center justify-between gap-3">
              <PersonName person={person} />
              <span className="shrink-0 text-xs text-muted-foreground">{editing ? "Editing" : "Has this open"}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Everyone can keep writing. If two of you change the same part, you pick which version stays.
        </p>
      </PopoverContent>
    </Popover>,
    focused,
  );
}
