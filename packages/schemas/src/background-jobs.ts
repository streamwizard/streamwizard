import { z } from "zod";

/**
 * rest-api's background jobs, as `GET /internal/jobs` answers and web-admin
 * shows them. `needs` holds what an off job waits for, in names of settings,
 * never a value.
 */
export const backgroundJobSchema = z.object({
  name: z.string(),
  on: z.boolean(),
  needs: z.array(z.string()),
});
export const backgroundJobsSchema = z.object({ jobs: z.array(backgroundJobSchema) });

export type BackgroundJob = z.infer<typeof backgroundJobSchema>;
