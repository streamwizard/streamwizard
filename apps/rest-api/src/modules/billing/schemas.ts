import { z } from "zod";

export const checkoutBodySchema = z.object({
  lookupKey: z.string().regex(/^[a-z0-9_]{1,100}$/),
});
