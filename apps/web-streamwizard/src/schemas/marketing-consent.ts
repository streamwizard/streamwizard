import { z } from "zod";

export const marketingConsentSchema = z.object({
  emailOptIn: z.boolean(),
  source: z.enum(["dashboard_prompt", "settings"]),
});

export type MarketingConsentInput = z.infer<typeof marketingConsentSchema>;
