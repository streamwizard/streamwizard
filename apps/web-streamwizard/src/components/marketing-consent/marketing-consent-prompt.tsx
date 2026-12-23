"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import { saveMarketingEmailConsent } from "@/actions/user/marketing-consent";
import { useActionTransition } from "@/hooks/use-action-transition";
import { MARKETING_EMAIL_WORDING } from "@/lib/marketing/consent-wording";

// Asks once, above the dashboard, until the account answers. Both buttons
// save an answer, so "No thanks" is as easy as "Yes" and the prompt doesn't
// come back either way. Nothing is pre-selected.
export function MarketingConsentPrompt() {
  const [answered, setAnswered] = useState(false);
  const [pending, startTransition] = useActionTransition();

  if (answered) return null;

  const answer = (emailOptIn: boolean) =>
    startTransition(async () => {
      const result = await saveMarketingEmailConsent({ emailOptIn, source: "dashboard_prompt" });
      if (!result.success) {
        toast.error(result.error ?? "That didn't save. Try again?");
        return;
      }
      setAnswered(true);
      toast.success(emailOptIn ? "You're on the list. We'll keep it short." : "Got it. No marketing email.");
    });

  return (
    <section
      aria-labelledby="marketing-consent-question"
      className="mb-4 flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <Mail className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 id="marketing-consent-question" className="text-sm font-medium">
            {MARKETING_EMAIL_WORDING.question}
          </h2>
          <p className="text-xs text-muted-foreground">{MARKETING_EMAIL_WORDING.detail}</p>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button variant="outline" size="sm" disabled={pending} onClick={() => answer(false)}>
          No thanks
        </Button>
        <Button size="sm" disabled={pending} onClick={() => answer(true)}>
          Yes, email me
        </Button>
      </div>
    </section>
  );
}
