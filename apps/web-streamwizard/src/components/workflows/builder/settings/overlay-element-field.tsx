"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label } from "@repo/ui";
import { ExternalLink, Plus, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { addWorkflowPlayer } from "@/actions/workflows/players";
import { requestOrFail } from "@/lib/actions/guard-request";
import { useBuilderOptions } from "../builder-options";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { EMPTY_TEXT, elementNotice, elementsFor, type OverlayElementInput } from "./overlay-elements";

/** The picker's value for "make a new overlay for it". */
const NEW_OVERLAY = "new";

/** Which overlay the new Workflow player goes in. The builder stays open, with its unsaved changes. */
function NewPlayerDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange(open: boolean): void; onAdded(itemId: string): void }) {
  const { overlays } = useBuilderOptions();
  const [picked, setPicked] = useState<string | null>(null);
  const overlay = picked ?? overlays[0]?.id ?? NEW_OVERLAY;
  const [pending, startTransition] = useActionTransition();
  const router = useRouter();

  const add = () =>
    startTransition(async () => {
      const { data, error } = await requestOrFail(
        () => addWorkflowPlayer(overlay === NEW_OVERLAY ? null : overlay),
        (error) => ({ data: null, error }),
        "StreamWizard didn't answer. Check if the player is in your overlay before you try again.",
      );
      if (!data) {
        toast.error(error ?? "Couldn't add the Workflow player.");
        return;
      }
      onAdded(data.itemId);
      onOpenChange(false);
      toast.success(`Added a Workflow player to "${data.overlayName}".`, {
        description: data.newOverlay ? "Add this overlay to OBS, then your workflows can play in it." : "It sits in the middle. Move it in the overlay editor.",
      });
      // Brings the new player into the pickers.
      router.refresh();
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle data-record="true">New Workflow player</DialogTitle>
          <DialogDescription data-record="true">
            The spot in your overlay where workflows play clips, videos, sounds and messages. It&apos;s empty until one does.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="new-player-overlay">Which overlay?</Label>
          <OptionPicker
            id="new-player-overlay"
            value={overlay}
            options={[...overlays.map(({ id, name }) => ({ value: id, label: name })), { value: NEW_OVERLAY, label: "A new overlay" }]}
            onChange={setPicked}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={pending} onClick={add}>
            {pending ? "Adding it" : "Add it"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Reads the overlays again when the streamer comes back from a tab they opened here to change one. */
function useRefreshAfterEditing(): () => void {
  const router = useRouter();
  const away = useRef(false);
  useEffect(() => {
    const onFocus = () => {
      if (!away.current) return;
      away.current = false;
      router.refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [router]);
  return () => {
    away.current = true;
  };
}

/** Picks an element of one of the streamer's overlays: a Workflow player to play in, or a text, timer or anything else to change. */
export function OverlayElementField({ id, input, value, onChange }: { id: string; input: OverlayElementInput; value: string; onChange(value: string): void }) {
  const { elements } = useBuilderOptions();
  const [adding, setAdding] = useState(false);
  // Picked the moment it's made, before the refreshed list has it.
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const offered = elementsFor(input, elements);
  const picked = offered.find((element) => element.id === value);
  const notice = value && value !== justAdded ? elementNotice(input, picked) : null;
  const isPlayer = input === "overlay_player";
  const leaveToEdit = useRefreshAfterEditing();

  return (
    <div className="space-y-2">
      {offered.length > 0 || value ? (
        <OptionPicker
          id={id}
          value={value}
          placeholder={isPlayer ? "Pick a player" : "Pick one"}
          options={offered.map((element) => ({
            value: element.id,
            label: element.label,
            detail: element.isVisible ? undefined : "Hidden",
            group: element.sceneName,
          }))}
          onChange={onChange}
          action={isPlayer ? { label: "New Workflow player", onSelect: () => setAdding(true) } : undefined}
        />
      ) : (
        <>
          <p className="text-muted-foreground text-sm">{EMPTY_TEXT[input]}</p>
          {isPlayer ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add a Workflow player
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" asChild>
              <Link href="/dashboard/overlays" target="_blank" onClick={leaveToEdit}>
                <ExternalLink className="h-4 w-4" /> Open my overlays
              </Link>
            </Button>
          )}
        </>
      )}
      {notice && (
        <p role="status" className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {notice}
        </p>
      )}
      {picked && (
        <Link
          href={`/dashboard/overlays/${picked.sceneId}/edit`}
          target="_blank"
          onClick={leaveToEdit}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline"
        >
          Open &quot;{picked.sceneName}&quot; in the overlay editor <ExternalLink className="h-3 w-3" />
        </Link>
      )}
      {isPlayer && (
        <NewPlayerDialog
          open={adding}
          onOpenChange={setAdding}
          onAdded={(itemId) => {
            setJustAdded(itemId);
            onChange(itemId);
          }}
        />
      )}
    </div>
  );
}
