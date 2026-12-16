import { z } from "zod";

// Body PostHog's webhook destination sends for a $workflows_email_unsubscribed
// event: the person's distinct id (our account id) and the category key they
// left, or "$all" when they left every marketing email.
export const emailUnsubscribeSchema = z.object({
  distinct_id: z.string().uuid(),
  category: z.string().min(1).max(64),
});
