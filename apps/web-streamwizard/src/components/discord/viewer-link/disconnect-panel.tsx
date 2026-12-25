import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";
import { VIEWER_PAGES } from "@/server/discord/viewer-link/paths";
import { DiscordButton, ViewerPanel } from "./panel";
import { viewerResult } from "./results";

/** Where disconnecting starts, and where it ends. */
export function DisconnectPanel({ result }: { result: unknown }) {
  const text = viewerResult("unlink", result);
  return (
    <ViewerPanel
      title={text?.title ?? "Disconnect Twitch from your Discord"}
      intro={
        <p>
          {text?.text ??
            "Discord tells us who you are, then we show what's connected and you decide. Nothing changes before that. If you have a StreamWizard account, it stays as it is."}
        </p>
      }
    >
      <div className="space-y-3">
        <DiscordButton purpose="unlink" quiet={result === "disconnected"}>
          {text?.again ?? "Continue with Discord"}
        </DiscordButton>
        <Button asChild variant="ghost" className="h-11 w-full">
          <Link href={VIEWER_PAGES.link}>{result === "disconnected" ? "Connect an account" : "Connect instead"}</Link>
        </Button>
      </div>
    </ViewerPanel>
  );
}
