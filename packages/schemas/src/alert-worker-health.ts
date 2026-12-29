import { z } from "zod";

/** What alert-worker answers on GET /health (with a 503 when its loop is stuck), and web-admin shows on /alerts. */
export const alertWorkerHealthSchema = z.object({
  /** False when no check has finished for too long. */
  ok: z.boolean(),
  /** When the last check of all rules finished, whether it worked or not. Null until the first one after a start. */
  lastPassAt: z.iso.datetime().nullable(),
  /** Whether that check worked. */
  lastPassOk: z.boolean().nullable(),
});

export type AlertWorkerHealth = z.infer<typeof alertWorkerHealthSchema>;
