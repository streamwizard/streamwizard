import type { ComponentProps } from "react";
import { CircleAlert } from "lucide-react";
import type { EditLock } from "@repo/cms/edit-lock";
import { Button } from "@repo/ui";
import { LOCK_TITLES } from "@/components/content/edit-lock-banner";
import { SIGN_IN_PROBLEMS } from "@/lib/auth/sign-in-problem";
import type { Refused } from "@/hooks/use-sign-in-problem";
import { cn } from "@/lib/utils";
import { focusIn } from "../checks/show-in-text";
import { SaveStatus } from "../save-status";
import { showPlace } from "../show-place";

interface BarStatusProps extends ComponentProps<typeof SaveStatus> {
  focused: boolean;
  lock: EditLock | null;
  refused: Refused | null;
}

function problemOf(lock: EditLock | null, refused: Refused | null): string | null {
  if (lock?.reason === "conflict") return "This post was changed somewhere else too. Pick a version.";
  if (lock) return LOCK_TITLES[lock.reason];
  return refused && SIGN_IN_PROBLEMS[refused.problem].message;
}

function showNotice() {
  // The first one above the text is the one this is about.
  const notice = document.querySelector<HTMLElement>("[data-focus-mode] > [role=alert]");
  if (!notice) return;
  showPlace(notice);
  focusIn(notice);
}

/**
 * Whether the draft is saved. In focus mode also what stands in the way of
 * that: there the text can be scrolled far away from the banner that says it.
 * A click goes to that banner. Up to 1280 px there is room for one of the two.
 */
export function BarStatus({ status, conflict, focused, lock, refused }: BarStatusProps) {
  const problem = focused ? problemOf(lock, refused) : null;
  return (
    <>
      <div className={cn("contents", problem && "max-xl:hidden")}>
        <SaveStatus status={status} conflict={conflict} />
      </div>
      {problem && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 min-w-0 shrink border-destructive/50 text-xs md:h-8"
          title={problem}
          onClick={showNotice}
        >
          <CircleAlert className="text-destructive" aria-hidden />
          <span className="truncate">{problem}</span>
        </Button>
      )}
    </>
  );
}
