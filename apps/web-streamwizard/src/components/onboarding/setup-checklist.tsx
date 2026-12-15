import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { Button } from "@repo/ui/components/ui/button";
import { discordInviteLink } from "@/lib/constant";
import { buildSetupSteps, nextSetupStep, type SetupProgress, type SetupStep } from "@/lib/onboarding/setup-steps";
import { RefreshOnFocus } from "./refresh-on-focus";

type SetupChecklistProps = {
  progress: SetupProgress;
  /** A small card above the stream stats, for someone who has streamed but has no overlay in OBS yet. */
  compact?: boolean;
};

// What a new account sees on the dashboard: the things that turn it into one
// that's used on stream, each ticked from real data, with the next one undone
// as the one big button. The full list re-checks when the streamer comes back
// to the tab, so a step done in OBS or Discord ticks off without a reload; the
// compact card sits on the stats page and doesn't, to keep that page cheap.
export function SetupChecklist({ progress, compact = false }: SetupChecklistProps) {
  const steps = buildSetupSteps(progress, discordInviteLink);
  const next = nextSetupStep(steps);
  const doneCount = steps.filter((s) => s.done).length;

  if (compact) {
    return (
      <div className="flex flex-col gap-3 rounded-2xl border border-purple-500/30 bg-purple-500/[0.06] p-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p data-record="true" className="text-sm font-medium">
            Finish setting up: {doneCount} of {steps.length} done
          </p>
          {next && (
            <p data-record="true" className="text-xs text-muted-foreground">
              <span data-record="true" className="text-foreground">Next: {next.label}.</span> {next.description}
            </p>
          )}
        </div>
        {next && <StepButton step={next} isNext />}
      </div>
    );
  }

  return (
    <div className="flex w-full max-w-2xl flex-col gap-5">
      <RefreshOnFocus />
      <div className="flex flex-col gap-2">
        <h1 data-record="true" className="text-xl font-semibold tracking-tight sm:text-2xl">Get set up</h1>
        <p data-record="true" className="text-sm text-muted-foreground">
          {doneCount} of {steps.length} done. Once you&apos;ve streamed, this page turns into your stream stats.
        </p>
        <div className="flex gap-1.5" aria-hidden>
          {steps.map((step) => (
            <div key={step.id} className={`h-1 flex-1 rounded-full ${step.done ? "bg-primary" : "bg-muted"}`} />
          ))}
        </div>
      </div>

      <ol className="flex flex-col gap-2">
        {steps.map((step) => {
          const isNext = step.id === next?.id;
          return (
            <li
              key={step.id}
              className={`relative flex items-start gap-3 rounded-2xl border p-4 ${
                isNext ? "border-purple-500/40 bg-purple-500/[0.06]" : "border-white/[0.08] bg-white/[0.02]"
              }`}
            >
              <span
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                  step.done ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
                }`}
              >
                {step.done && <Check className="h-3 w-3" />}
                <span className="sr-only">{step.done ? "Done" : "Not done yet"}</span>
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p data-record="true" className={`text-sm font-medium ${step.done ? "text-muted-foreground line-through" : ""}`}>
                  {step.label}
                </p>
                {!step.done && <p data-record="true" className="text-xs leading-relaxed text-muted-foreground">{step.description}</p>}
              </div>
              {!step.done && <StepButton step={step} isNext={isNext} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function StepButton({ step, isNext }: { step: SetupStep; isNext: boolean }) {
  if (!step.href || !step.cta) return null;
  const variant = isNext ? "default" : "outline";
  if (step.external) {
    return (
      <Button asChild size="sm" variant={variant} className="shrink-0">
        <a data-record="true" href={step.href} target="_blank" rel="noopener noreferrer">
          <FaDiscord className="mr-1.5 h-3.5 w-3.5" />
          {step.cta}
          <ArrowUpRight className="ml-1.5 h-3.5 w-3.5" />
        </a>
      </Button>
    );
  }
  return (
    <Button asChild size="sm" variant={variant} className="shrink-0">
      <Link data-record="true" href={step.href}>
        {step.cta}
        {isNext && <ArrowRight className="ml-1.5 h-3.5 w-3.5" />}
      </Link>
    </Button>
  );
}
