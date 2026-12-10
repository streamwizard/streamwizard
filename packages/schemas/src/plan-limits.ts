import { z } from "zod";

/**
 * `plans.limits` of a cloud_obs plan. The database stores it as free jsonb, so
 * whoever reads it checks the shape here instead of casting.
 */
export const cloudObsPlanLimitsSchema = z.object({
  resolution: z.string().min(1),
  fps: z.number().int().positive(),
  max_instances: z.number().int().positive(),
  memory_mb: z.number().int().positive(),
  cpu_quota: z.number().positive(),
  shm_size: z.string().min(1),
  vram_mb: z.number().int().positive(),
  // Names the plan-owned OBS template folder under obs-templates/ whose profile
  // (resolution/fps/encoder) each instance is seeded from. Optional: plans seeded
  // before this key exists fall back to the manager's DEFAULT_TEMPLATE.
  config_template: z.string().min(1).optional(),
});

export type CloudObsPlanLimits = z.infer<typeof cloudObsPlanLimitsSchema>;
