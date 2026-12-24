import { ViewerFacts } from "./facts";
import { DiscordButton, ViewerPanel } from "./panel";
import { viewerResult } from "./results";

/** How to get a Twitch account on a Discord profile, as Discord names things in its own settings. */
function AddTwitchSteps() {
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-foreground marker:text-muted-foreground">
      <li>Open Discord and go to User Settings. On a phone: tap your picture, then the gear.</li>
      <li>Open Connections, add Twitch and log in there.</li>
      <li>Is Twitch in the list already? Remove it and add it again, so Discord can check it&apos;s yours.</li>
      <li>Come back here and try again.</li>
    </ol>
  );
}

/** Where a viewer starts, and where they land when a try didn't end in a connection. */
export function ConnectPanel({ result }: { result: unknown }) {
  const text = viewerResult("link", result);
  return (
    <ViewerPanel
      title={text?.title ?? "Connect Twitch to your Discord"}
      intro={
        <>
          <p>
            {text?.text ??
              "Do it once, and servers that use StreamWizard can give you roles for following, subbing and more. You don't need a StreamWizard account, and if you have one, it stays as it is."}
          </p>
          {result === "no_twitch" && <AddTwitchSteps />}
        </>
      }
    >
      {/* After a try they have read it: then the button comes first. */}
      {text && <DiscordButton purpose="link">{text.again}</DiscordButton>}
      <ViewerFacts />
      {!text && (
        <div className="space-y-2">
          <DiscordButton purpose="link">Connect with Discord</DiscordButton>
          <p className="text-center text-xs text-muted-foreground">Discord asks if it&apos;s okay. You may have to log in there first.</p>
        </div>
      )}
      <div className="space-y-3 border-t pt-6">
        <p className="text-sm text-muted-foreground">Connected already, and done with it?</p>
        <DiscordButton purpose="unlink" quiet>
          Disconnect
        </DiscordButton>
      </div>
    </ViewerPanel>
  );
}
