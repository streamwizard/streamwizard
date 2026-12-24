/**
 * What a Cloud OBS plan allows (`plans.limits`). rest-api hands it to a node
 * when it creates or starts an instance: GET /api/obs-nodes/subscriptions/:id/limits.
 */
export interface CloudObsPlanLimits {
  resolution: string;
  fps: number;
  max_instances: number;
  memory_mb: number;
  cpu_quota: number;
  shm_size: string;
  vram_mb: number;
  /**
   * The plan's OBS template folder under obs-templates/, whose profile
   * (resolution, fps, encoder) every instance starts from. Plans from before
   * this key existed use the node's DEFAULT_TEMPLATE.
   */
  config_template?: string;
}
