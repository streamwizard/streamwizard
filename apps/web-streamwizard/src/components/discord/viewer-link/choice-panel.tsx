import Link from "next/link";
import { Button } from "@repo/ui/components/ui/button";
import { saveViewerLink } from "@/actions/discord/viewer-link";
import type { ViewerChoice } from "@/server/discord/viewer-link/viewer-link";
import { VIEWER_PAGES } from "@/server/discord/viewer-link/paths";
import { ViewerPanel } from "./panel";
import { ViewerForm } from "./viewer-form";

function Cancel() {
  return (
    <Button asChild variant="ghost" className="h-11 w-full">
      <Link href={VIEWER_PAGES.link}>Leave it as it is</Link>
    </Button>
  );
}

/** What the other connection loses, for the one account there is to pick. */
function OneAccount({ account, current }: { account: ViewerChoice["accounts"][number]; current: ViewerChoice["current"] }) {
  const elsewhere = account.connected === "elsewhere";
  // Neither is left when somebody undid the other connection in the meantime.
  const title = current ? `Switch to ${account.name}?` : elsewhere ? `Move ${account.name} to this Discord account?` : `Connect ${account.name}?`;
  return (
    <ViewerPanel
      title={title}
      intro={
        <>
          {current && (
            <p>
              Your Discord account is connected to {current.name} now, and it can have one Twitch account. If you switch, {current.name} is
              disconnected and the roles it got you come off.
            </p>
          )}
          {elsewhere && (
            <p>
              {account.name} is connected to another Discord account now. If you connect it here, that one is disconnected and loses the roles
              it got.
            </p>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <ViewerForm action={saveViewerLink} submit={`Connect ${account.name}`}>
          <input type="hidden" name="twitchUserId" value={account.id} />
        </ViewerForm>
        <Cancel />
      </div>
    </ViewerPanel>
  );
}

const NOTES = {
  now: "Connected to this Discord account now.",
  elsewhere: "Connected to another Discord account now. Pick it, and that one is disconnected and loses the roles it got.",
};

/** Asked when there is more than one Twitch account, or when connecting ends another connection. */
export function ChoicePanel({ accounts, current }: ViewerChoice) {
  const [only, ...more] = accounts;
  if (only && more.length === 0) {
    return <OneAccount account={only} current={only.connected === "now" ? null : current} />;
  }

  return (
    <ViewerPanel
      title="Which Twitch account do you want to connect?"
      intro={
        <p>
          {current
            ? `Your Discord account is connected to ${current.name} now, and it can have one Twitch account. Pick another one, and the roles ${current.name} got you come off.`
            : "Your Discord profile has more than one, and we connect one of them. You can switch later on the same page."}
        </p>
      }
    >
      <div className="space-y-3">
        <ViewerForm action={saveViewerLink} submit="Connect this account">
          <fieldset className="space-y-3">
            <legend className="sr-only">Twitch account</legend>
            {accounts.map(({ id, name, connected }) => (
              <label
                key={id}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-4 text-sm has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
              >
                <input
                  type="radio"
                  name="twitchUserId"
                  value={id}
                  required
                  defaultChecked={connected === "now"}
                  className="mt-0.5 size-4 shrink-0 accent-primary outline-none"
                />
                <span className="min-w-0">
                  <span className="block font-medium wrap-anywhere">{name}</span>
                  {connected && <span className="block text-muted-foreground">{NOTES[connected]}</span>}
                </span>
              </label>
            ))}
          </fieldset>
        </ViewerForm>
        <Cancel />
      </div>
    </ViewerPanel>
  );
}
