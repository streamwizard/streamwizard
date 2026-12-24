import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";
import { removeViewerLink } from "@/actions/discord/viewer-link";
import { VIEWER_PAGES } from "@/server/discord/viewer-link/paths";
import { DiscordButton, ViewerPanel } from "./panel";
import { ViewerForm } from "./viewer-form";

/** The end of connecting. */
export function ConnectedPanel({ name, isNew }: { name: string; isNew: boolean }) {
  return (
    <ViewerPanel
      title={isNew ? `${name} is connected` : `${name} was connected already`}
      intro={
        <>
          <p>
            {isNew
              ? "Servers that use StreamWizard know you now. The roles they give out show up in a few minutes."
              : "So there's nothing left to do. Missing a role? The server decides which ones it gives out, and a new one can take a few minutes."}
          </p>
          <p>You can close this page and go back to Discord.</p>
        </>
      }
    >
      <div className="space-y-3 border-t pt-6">
        <p className="text-sm text-muted-foreground">You can undo it any time. The link in Discord brings you back here.</p>
        <DiscordButton purpose="unlink" quiet>
          Disconnect
        </DiscordButton>
      </div>
    </ViewerPanel>
  );
}

/** The last question before a connection is gone. */
export function ConfirmDisconnectPanel({ id, name }: { id: string; name: string }) {
  return (
    <ViewerPanel
      title={`Disconnect ${name}?`}
      intro={
        <p>
          Servers can&apos;t see any more that {name} is you, and the roles you got through it come off. You can connect again whenever you
          like.
        </p>
      }
    >
      <div className="space-y-3">
        <ViewerForm action={removeViewerLink} submit={`Disconnect ${name}`} variant="destructive">
          <input type="hidden" name="twitchUserId" value={id} />
        </ViewerForm>
        <Button asChild variant="ghost" className="h-11 w-full">
          <Link href={VIEWER_PAGES.link}>Stay connected</Link>
        </Button>
      </div>
    </ViewerPanel>
  );
}
