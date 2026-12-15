"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { Button } from "@repo/ui";
import { discordDocsLink, discordInviteLink } from "@/lib/constant";

type DiscordStepProps = {
  linked: boolean;
  joined: boolean;
  inviteOpened: boolean;
  linking: boolean;
  busy: boolean;
  onLink: () => void;
  onInviteOpened: () => void;
};

// The last step: get into the StreamWizard Discord. Linking and joining are
// two buttons on one screen, in order, each ticking off when it's done.
// Linking leaves for Discord's consent screen and comes back to this step.
export function DiscordStep({ linked, joined, inviteOpened, linking, busy, onLink, onInviteOpened }: DiscordStepProps) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">{joined ? "You're in." : "Come hang out in the Discord."}</h2>
        <p className="text-sm text-muted-foreground">
          {joined
            ? "Your Verified Member role is live in the StreamWizard Discord."
            : "Quick help, streamers to collab with, and your stream posted in the server when you go live."}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Row
          number={1}
          done={linked}
          title={linked ? "Discord linked" : "Link your Discord"}
          description="Ten seconds. We only ask for your Discord ID."
        >
          <Button size="sm" onClick={onLink} disabled={busy} className={DISCORD_BUTTON}>
            <FaDiscord className="mr-1.5 h-3.5 w-3.5" />
            {linking ? "Connecting…" : "Link"}
          </Button>
        </Row>
        <Row
          number={2}
          done={joined}
          title={joined ? "Joined the server" : "Join the server"}
          description={
            linked ? "Your Verified Member role is waiting inside." : "Link first and you get the Verified Member role."
          }
        >
          <Button
            size="sm"
            asChild
            variant={inviteOpened ? "outline" : "default"}
            className={inviteOpened ? "" : DISCORD_BUTTON}
          >
            <a href={discordInviteLink} target="_blank" rel="noopener noreferrer" onClick={onInviteOpened}>
              <FaDiscord className="mr-1.5 h-3.5 w-3.5" />
              {inviteOpened ? "Open again" : "Join"}
            </a>
          </Button>
        </Row>
      </div>

      <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5865F2]" />
          Go live and your title, game and link land in the server, plus the Live role while you stream
        </li>
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5865F2]" />
          Open a ticket and we already know which account is yours
        </li>
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5865F2]" />
          First to know when new features ship
        </li>
      </ul>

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
            onClick={() => {
              setChecking(true);
              router.refresh();
            }}
            disabled={checking}
            className="text-xs text-muted-foreground underline underline-offset-4 disabled:opacity-50"
          >
            {checking ? "Checking…" : "Already joined? Check again"}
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
        <p className="text-sm font-medium">{title}</p>
        {!done && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {!done && <div className="shrink-0">{children}</div>}
    </div>
  );
}
