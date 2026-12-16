"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowUpRight, X } from "lucide-react";
import type { SetupBlockerAnswer } from "@repo/posthog";
import { Button, Textarea } from "@repo/ui";
import { answerSetupBlocker, dismissSetupBlocker } from "@/actions/user/setup-blocker";
import { discordInviteLink, docsLink } from "@/lib/constant";
import { SETUP_BLOCKER_DETAILS_MAX, SETUP_BLOCKER_DETAILS_PROMPT } from "@/lib/onboarding/setup-blocker";
import { trackAction } from "@/lib/tracking/track-action";

// One question for an account a few days in with no overlay in OBS. The
// dashboard decides who gets it (lib/onboarding/setup-blocker.ts); this card
// asks, records, and then tries to help with whatever the answer was.
//
// Every piece of our own copy is marked data-record so it shows in session
// replays. The text box is an input, so it stays masked.

const OBS_GUIDE = `${docsLink}/overlays/obs-setup`;

const OPTIONS: { answer: SetupBlockerAnswer; label: string }[] = [
  { answer: "no_time", label: "I haven't had time yet" },
  { answer: "stuck_in_obs", label: "I got stuck adding it to OBS" },
  { answer: "not_obs", label: "I don't use OBS" },
  { answer: "no_overlay_liked", label: "I didn't find an overlay I liked" },
  { answer: "not_streaming", label: "I'm not streaming right now" },
  { answer: "just_looking", label: "I was just looking around" },
  { answer: "other", label: "Something else" },
];

type Help = { text: string; link?: { href: string; label: string; external?: boolean } };

const HELP: Record<SetupBlockerAnswer, Help> = {
  no_time: { text: "No rush. This list keeps your place." },
  not_streaming: { text: "No rush. This list keeps your place for when you're back." },
  just_looking: { text: "Fair. When you want to try one, it takes about two minutes." },
  stuck_in_obs: {
    text: "Here's the OBS setup step by step. Still stuck? Ask in the Discord, someone usually answers fast.",
    link: { href: OBS_GUIDE, label: "Open the OBS guide", external: true },
  },
  not_obs: {
    text: "Thanks, that tells us what to support next. If your app can add a web page or browser source, the overlay link works there too.",
  },
  no_overlay_liked: {
    text: "There are more templates on the Overlays page, and you can change every part of each one.",
    link: { href: "/dashboard/overlays", label: "See all overlays" },
  },
  other: {
    text: "Thanks. If you want a hand with it, the Discord is the quickest way to reach us.",
    link: { href: discordInviteLink, label: "Ask in the Discord", external: true },
  },
};

type Stage = { step: "ask" } | { step: "details"; answer: SetupBlockerAnswer } | { step: "done"; answer: SetupBlockerAnswer };

type SetupBlockerCardProps = {
  /** Show the question. False once answered or snoozed; the card stays mounted so its help survives a refresh. */
  ask: boolean;
};

export function SetupBlockerCard({ ask }: SetupBlockerCardProps) {
  const [stage, setStage] = useState<Stage>({ step: "ask" });
  const [details, setDetails] = useState("");
  const [hidden, setHidden] = useState(false);
  const [busy, startTransition] = useTransition();
  const reported = useRef(false);

  useEffect(() => {
    if (!ask || reported.current) return;
    reported.current = true;
    trackAction("setup_blocker_shown", {});
  }, [ask]);

  // Before an answer, the server decides; after one, the help stays until closed.
  if (hidden || (stage.step !== "done" && !ask)) return null;

  function send(answer: SetupBlockerAnswer, text?: string) {
    startTransition(async () => {
      // A failed save still moves on: the help is worth showing either way.
      await answerSetupBlocker({ answer, details: text }).catch(() => false);
      setStage({ step: "done", answer });
    });
  }

  function pick(answer: SetupBlockerAnswer) {
    if (SETUP_BLOCKER_DETAILS_PROMPT[answer]) setStage({ step: "details", answer });
    else send(answer);
  }

  function notNow() {
    setHidden(true);
    void dismissSetupBlocker().catch(() => false);
  }

  return (
    <section
      aria-label="A quick question"
      className="relative flex w-full max-w-2xl flex-col gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4"
    >
      {stage.step !== "done" && (
        <button
          type="button"
          onClick={notNow}
          disabled={busy}
          className="absolute right-3 top-3 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
          aria-label="Not now"
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {stage.step === "ask" && (
        <>
          <div className="flex flex-col gap-1 pr-8">
            <p data-record="true" className="text-sm font-medium">
              Quick one: what&apos;s kept you from getting an overlay on stream?
            </p>
            <p data-record="true" className="text-xs text-muted-foreground">
              Pick whatever fits best. It helps us fix the right thing.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {OPTIONS.map((option) => (
              <Button
                data-record="true"
                key={option.answer}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => pick(option.answer)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </>
      )}

      {stage.step === "details" && (
        <form
          className="flex flex-col gap-2 pr-8"
          onSubmit={(e) => {
            e.preventDefault();
            send(stage.answer, details);
          }}
        >
          <label data-record="true" htmlFor="setup-blocker-details" className="text-sm font-medium">
            {SETUP_BLOCKER_DETAILS_PROMPT[stage.answer]}
          </label>
          <Textarea
            id="setup-blocker-details"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            maxLength={SETUP_BLOCKER_DETAILS_MAX}
            rows={2}
            autoFocus
            className="text-sm"
          />
          <p data-record="true" className="text-xs text-muted-foreground">
            Optional. Please leave out anything personal, like your email.
          </p>
          <div className="flex gap-2">
            <Button data-record="true" type="submit" size="sm" disabled={busy}>
              Send
            </Button>
            <Button data-record="true" type="button" size="sm" variant="ghost" disabled={busy} onClick={() => send(stage.answer)}>
              Skip
            </Button>
          </div>
        </form>
      )}

      {stage.step === "done" && <Thanks help={HELP[stage.answer]} onClose={() => setHidden(true)} />}
    </section>
  );
}

function Thanks({ help, onClose }: { help: Help; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <p data-record="true" className="flex-1 text-sm text-muted-foreground">
        {help.text}
      </p>
      <div className="flex shrink-0 gap-2">
        {help.link &&
          (help.link.external ? (
            <Button asChild size="sm">
              <a data-record="true" href={help.link.href} target="_blank" rel="noopener noreferrer">
                {help.link.label}
                <ArrowUpRight className="ml-1.5 h-3.5 w-3.5" />
              </a>
            </Button>
          ) : (
            <Button asChild size="sm">
              <Link data-record="true" href={help.link.href}>
                {help.link.label}
              </Link>
            </Button>
          ))}
        <Button data-record="true" size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
