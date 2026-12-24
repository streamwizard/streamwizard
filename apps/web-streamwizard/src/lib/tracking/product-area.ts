import type { EventMap } from "@repo/posthog";

export type ProductArea = EventMap["account_active"]["area"];

export const PRODUCT_AREAS = [
  "home",
  "overlays",
  "widgets",
  "clips",
  "vods",
  "media",
  "workflows",
  "irl",
  "cloud_obs",
  "discord",
  "deck",
  "settings",
  "upgrade",
  "other",
] as const satisfies readonly ProductArea[];

// The first match wins.
const BY_PATH: [prefix: string, area: ProductArea][] = [
  ["/deck", "deck"],
  ["/obs-viewer", "cloud_obs"],
  ["/dashboard/irl/obs", "cloud_obs"],
  ["/dashboard/irl", "irl"],
  ["/dashboard/folders", "clips"],
  ...PRODUCT_AREAS.map((area): [string, ProductArea] => [`/dashboard/${area}`, area]),
];

/** The part of the product a dashboard page belongs to. */
export function productArea(pathname: string): ProductArea {
  if (/^\/dashboard\/?$/.test(pathname)) return "home";
  return BY_PATH.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1] ?? "other";
}
