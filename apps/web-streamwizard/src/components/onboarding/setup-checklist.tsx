import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { Button } from "@repo/ui/components/ui/button";
import { discordInviteLink } from "@/lib/constant";
import { buildSetupSteps, nextSetupStep, type SetupProgress } from "@/lib/onboarding/setup-steps";

// What an empty dashboard shows instead of "nothing here yet": the four
// things that turn a new account into one that's used on stream, each one
// ticked from real data and the next one undone as the one big button.
export function SetupChecklist(progress: SetupProgress) {
  const steps = buildSetupSteps(progress);
  const next = nextSetupStep(steps);
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Get set up</h1>
        <p className="text-sm text-muted-foreground">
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
                <p className={`text-sm font-medium ${step.done ? "text-muted-foreground line-through" : ""}`}>
                  {step.label}
                </p>
                {!step.done && <p className="text-xs leading-relaxed text-muted-foreground">{step.description}</p>}
              </div>
              {!step.done && step.href && step.cta && (
                <Button asChild size="sm" variant={isNext ? "default" : "outline"} className="shrink-0">
                  <Link href={step.href}>
                    {step.cta}
                    {isNext && <ArrowRight className="ml-1.5 h-3.5 w-3.5" />}
                  </Link>
                </Button>
              )}
            </li>
          );
        })}
      </ol>

      <a
        href={discordInviteLink}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-2 self-start text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <FaDiscord className="h-4 w-4" />
        Stuck, or got an idea? Ask in the StreamWizard Discord.
      </a>
    </div>
  );
}
