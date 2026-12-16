import { z } from "zod";

// Body PostHog's webhook destination sends for a $workflows_email_unsubscribed
// event. PostHog records unsubscribes under the email address, not the
// account, and the destination maps the category id to its key ("$all" for
// every marketing email).
export const emailUnsubscribeSchema = z.object({
  email: z.string().email().max(320),
  category: z.string().min(1).max(64),
});
