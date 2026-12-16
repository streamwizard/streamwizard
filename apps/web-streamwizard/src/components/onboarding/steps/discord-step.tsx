"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { Button } from "@repo/ui";
import { discordDocsLink, discordInviteLink } from "@/lib/constant";
import { RefreshOnFocus } from "../refresh-on-focus";

type DiscordStepProps = {
  linked: boolean;
  joined: boolean;
  inviteOpened: boolean;
  linking: boolean;
  busy: boolean;
  onLink: () => void;
  onInviteOpened: () => void;
};

// The last step: get into the StreamWizard Discord. Join first, since that is
// the point; linking after it gives the Verified Member role and turns on the
// go-live posts. Linking leaves for Discord's consent screen and comes back
// to this step. Coming back to this tab re-checks, so joining in another tab
// ticks off on its own.
export function DiscordStep({ linked, joined, inviteOpened, linking, busy, onLink, onInviteOpened }: DiscordStepProps) {
  const router = useRouter();
  const [checking, startChecking] = useTransition();

  return (
    <div className="flex flex-col gap-5">
      {!joined && <RefreshOnFocus />}
      <div className="flex flex-col gap-2">
        <h2 data-record="true" className="text-xl font-semibold">
          {joined ? "You're in." : "Get your stream posted in the Discord."}
        </h2>
        <p data-record="true" className="text-sm text-muted-foreground">
          {joined
            ? "Your Verified Member role is live in the StreamWizard Discord."
            : "Go live and your title, game and link land in the StreamWizard server, with the Live role while you stream."}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Row
          number={1}
          done={joined}
          title={joined ? "Joined the server" : "Join the server"}
          description="Quick help, streamers to collab with, and new features first."
        >
          <Button
            size="sm"
            asChild
            variant={inviteOpened ? "outline" : "default"}
            className={inviteOpened ? "" : DISCORD_BUTTON}
          >
            <a data-record="true" href={discordInviteLink} target="_blank" rel="noopener noreferrer" onClick={onInviteOpened}>
              <FaDiscord className="mr-1.5 h-3.5 w-3.5" />
              {inviteOpened ? "Open again" : "Join"}
            </a>
          </Button>
        </Row>
        <Row
          number={2}
          done={linked}
          title={linked ? "Discord linked" : "Link your Discord"}
          description="Turns on your go-live posts and the Verified Member role. We get your Discord name, picture and email."
        >
          <Button data-record="true" size="sm" onClick={onLink} disabled={busy} className={DISCORD_BUTTON}>
            <FaDiscord className="mr-1.5 h-3.5 w-3.5" />
            {linking ? "Connecting..." : "Link"}
          </Button>
        </Row>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <a
          href={discordDocsLink}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Read all benefits
          <ArrowUpRight className="h-3 w-3" />
        </a>
        {linked && !joined && (
          <button
            type="button"
            onClick={() => startChecking(() => router.refresh())}
            disabled={checking}
            className="text-xs text-muted-foreground underline underline-offset-4 disabled:opacity-50"
          >
            {checking ? "Checking..." : "Already joined? Check again"}
          </button>
        )}
      </div>
    </div>
  );
}

// Discord's own blurple.
const DISCORD_BUTTON = "bg-[#5865F2] text-white hover:bg-[#4752C4]";

function Row({
  number,
  done,
  title,
  description,
  children,
}: {
  number: number;
  done: boolean;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
          done ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" : "border-[#5865F2]/30 text-[#5865F2]"
        }`}
      >
        {done ? <Check className="h-3.5 w-3.5" /> : number}
      </span>
      <div className="min-w-0 flex-1">
        <p data-record="true" className="text-sm font-medium">{title}</p>
        {!done && <p data-record="true" className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {!done && <div className="shrink-0">{children}</div>}
    </div>
  );
}
