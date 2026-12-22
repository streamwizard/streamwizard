import { z } from "zod";

/**
 * `cms_content_stats.top_links`: written by rest-api, read by web-admin.
 * `target` is a path for our own pages and only the host for other sites.
 */
export const topLinkSchema = z.object({
  type: z.enum(["internal", "external"]),
  target: z.string().min(1),
  clicks: z.number().int().positive(),
});
export const topLinksSchema = z.array(topLinkSchema);

export type TopLink = z.infer<typeof topLinkSchema>;
