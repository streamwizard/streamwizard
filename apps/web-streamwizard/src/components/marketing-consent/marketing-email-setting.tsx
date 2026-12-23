"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Label } from "@repo/ui";
import { Switch } from "@repo/ui";
import { saveMarketingEmailConsent } from "@/actions/user/marketing-consent";
import { useActionTransition } from "@/hooks/use-action-transition";
import { MARKETING_EMAIL_WORDING } from "@/lib/marketing/consent-wording";

interface MarketingEmailSettingProps {
  // Null when the account never answered: shown as off.
  initialOptIn: boolean | null;
}

// Saves on toggle, since a consent change should never wait on another form's
// Save button.
export function MarketingEmailSetting({ initialOptIn }: MarketingEmailSettingProps) {
  const [optIn, setOptIn] = useState(initialOptIn ?? false);
  const [pending, startTransition] = useActionTransition();

  const change = (next: boolean) =>
    startTransition(async () => {
      const result = await saveMarketingEmailConsent({ emailOptIn: next, source: "settings" });
      if (!result.success) {
        toast.error(result.error ?? "That didn't save. Try again?");
        return;
      }
      setOptIn(next);
      toast.success(next ? "Marketing email on." : "Marketing email off.");
    });

  return (
    <div className="flex items-center justify-between min-h-[56px] py-3 gap-4">
      <div className="flex items-center gap-3">
        <Mail className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="marketing-email" className="text-sm font-medium leading-snug cursor-pointer">
            {MARKETING_EMAIL_WORDING.settingsLabel}
          </Label>
          <span className="text-xs text-muted-foreground">{MARKETING_EMAIL_WORDING.settingsDetail}</span>
        </div>
      </div>
      <Switch id="marketing-email" checked={optIn} disabled={pending} onCheckedChange={change} />
    </div>
  );
}
