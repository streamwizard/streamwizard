"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Checkbox,
  Label,
} from "@repo/ui";
import { loadRestoreOptionsAction, restoreRevisionAction, type RestoreOptionsResult } from "@/actions/cms/content";
import { LocalTime } from "@/components/shared/local-time";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { RestoreSetting } from "@/lib/cms/restore/restore-settings";

/** Restores a version into the draft: the content, plus the old settings someone ticks. */
export function RestoreButton({
  contentId,
  lockVersion,
  revision,
}: {
  contentId: string;
  lockVersion: number;
  revision: { id: string };
}) {
  const uid = useId();
  const router = useRouter();
  const [loading, startLoading] = useActionTransition();
  const [restoring, startRestoring] = useActionTransition();
  const [options, setOptions] = useState<RestoreOptionsResult | null>(null);
  const [ticked, setTicked] = useState<RestoreSetting[]>([]);

  const load = () => {
    setOptions(null);
    setTicked([]);
    startLoading(async () => setOptions(await loadRestoreOptionsAction(contentId, revision.id)));
  };
  const restore = () =>
    startRestoring(async () => {
      const result = await restoreRevisionAction(contentId, lockVersion, revision.id, ticked);
      if (result.error) return void toast.error(result.error);
      toast.success("Restored into the draft.");
      for (const note of result.notes) toast.warning(note);
      router.push(`/content/${contentId}`);
      router.refresh();
    });

  return (
    <AlertDialog onOpenChange={(open) => open && load()}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-11 md:h-8" disabled={restoring}>
          <RotateCcw aria-hidden />
          Restore
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Restore this version?</AlertDialogTitle>
          <AlertDialogDescription>
            Your draft now is kept in history.{" "}
            {options?.goesLiveAt ? (
              <>
                This post is scheduled, so what you restore goes live on <LocalTime iso={options.goesLiveAt} />.
              </>
            ) : (
              "Nothing changes on the site until you publish."
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="text-sm" aria-live="polite">
          {loading && <p className="text-muted-foreground">Checking the settings of that version…</p>}
          {!loading && !options?.settings && (
            <p>Couldn&apos;t load the settings of that version. You can still restore the content.</p>
          )}
          {!loading && options?.settings && options.settings.length > 0 && (
            <fieldset className="grid gap-3">
              <legend className="mb-3">Also bring back:</legend>
              {options.settings.map(({ key, label }) => (
                <div key={key} className="flex items-start gap-2">
                  <Checkbox
                    id={`${uid}-${key}`}
                    checked={ticked.includes(key)}
                    onCheckedChange={(value) =>
                      setTicked((now) => (value === true ? [...now, key] : now.filter((other) => other !== key)))
                    }
                    className="mt-0.5"
                  />
                  <Label htmlFor={`${uid}-${key}`} className="min-w-0 font-normal leading-snug break-all">
                    {label}
                  </Label>
                </div>
              ))}
            </fieldset>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={restore} disabled={loading}>
            Restore
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
