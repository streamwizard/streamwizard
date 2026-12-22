import { z } from "zod";
import { type EdgeKind, PATH_ID_PATTERN, pathEdgeKind } from "../definition/schema";

/**
 * "Random split": named paths, each with a weight, and the run takes one of
 * them at random in proportion ("Path A 70, Path B 30"). The pick is seeded
 * by the run and step, so a retried job takes the same path.
 */

export const MIN_RANDOM_PATHS = 2;
export const MAX_RANDOM_PATHS = 5;

export const RandomPathSchema = z.object({
  id: z.string().regex(PATH_ID_PATTERN),
  name: z.string().trim().min(1, "Give every path a name.").max(40),
  weight: z.number().int().min(1).max(100),
});
export type RandomPath = z.infer<typeof RandomPathSchema>;

export const RandomPathsSchema = z
  .array(RandomPathSchema)
  .min(MIN_RANDOM_PATHS)
  .max(MAX_RANDOM_PATHS)
  .refine((paths) => new Set(paths.map((p) => p.id)).size === paths.length, "Two paths share an id.");

/** The paths as stored, read leniently: the builder shows a half-filled step too. */
export function storedRandomPaths(config: Record<string, unknown>): { id: string; name: string; weight: number }[] {
  const raw = Array.isArray(config.paths) ? config.paths : [];
  return raw.flatMap((item) => {
    const path = item as { id?: unknown; name?: unknown; weight?: unknown };
    if (typeof path.id !== "string" || !PATH_ID_PATTERN.test(path.id)) return [];
    const weight = typeof path.weight === "number" && Number.isFinite(path.weight) ? path.weight : 0;
    return [{ id: path.id, name: typeof path.name === "string" ? path.name : "", weight }];
  });
}

/** Each path's share in whole percent, as the builder and the canvas labels show it. */
export function pathShares(paths: readonly { weight: number }[]): number[] {
  const total = paths.reduce((sum, p) => sum + Math.max(0, p.weight), 0);
  return paths.map((p) => (total > 0 ? Math.round((Math.max(0, p.weight) / total) * 100) : 0));
}

/**
 * A number in [0, 1) from a string (FNV-1a, then murmur3's final mix), so the
 * same seed always picks the same path. The mix spreads a small difference
 * over the whole number: two splits in one run only differ in the step at the
 * end of their seed, and must not land on the same side.
 */
export function seededFraction(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x1_0000_0000;
}

/** The path a fraction in [0, 1) lands on, in proportion to the weights. */
export function pickRandomPath(paths: readonly RandomPath[], fraction: number): { kind: EdgeKind; label: string } {
  const total = paths.reduce((sum, p) => sum + p.weight, 0);
  let point = fraction * total;
  for (const path of paths) {
    point -= path.weight;
    if (point < 0) return { kind: pathEdgeKind(path.id), label: path.name };
  }
  const last = paths[paths.length - 1] as RandomPath;
  return { kind: pathEdgeKind(last.id), label: last.name };
}
