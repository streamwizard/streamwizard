import type { CaptureResult } from "posthog-js";
import { cleanAddress, isAddress, isSafeCampaignTag, maskPreviewPaths } from "./lib/page-address";

// Nothing on a CMS preview page is tracked. Its token can still show up in a
// later event: PostHog copies the previous page into $prev_pageview_pathname,
// and web vitals nest the navigation URL.
function onPreviewPage(properties: Record<string, unknown>): boolean {
  const pathname = properties.$pathname ?? properties.$current_url;
  if (typeof pathname !== "string") return false;
  try {
    return new URL(pathname, window.location.origin).pathname.startsWith("/preview/");
  } catch {
    return false;
  }
}

function mapTexts(value: unknown, change: (text: string) => string, depth = 0): unknown {
  if (typeof value === "string") return change(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => mapTexts(item, change, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = mapTexts(item, change, depth + 1);
  return out;
}

const cleanText = (text: string) => (isAddress(text) ? cleanAddress(text) : maskPreviewPaths(text));

// A click also describes the clicked elements in one text, each attribute as
// name="value", with \" for a quote inside a value.
const cleanElementsChain = (chain: string) =>
  chain.replace(/="((?:[^"\\]|\\.)*)"/g, (_, value: string) => `="${cleanText(value)}"`);

// `title` is the title of the page, and a VOD's page is named after the VOD.
// The keyword is what someone typed in the search engine that sent them.
const DROPPED = /^title$|ph_keyword$/;
const CAMPAIGN_TAG = /(?:^|_)utm_\w+$/;

const isDropped = (key: string, value: unknown) =>
  DROPPED.test(key) || (CAMPAIGN_TAG.test(key) && typeof value === "string" && !isSafeCampaignTag(value));

function cleanProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (isDropped(key, value)) continue;
    out[key] =
      key === "$elements_chain" && typeof value === "string" ? cleanElementsChain(value) : mapTexts(value, cleanText);
  }
  return out;
}

export function scrubEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event?.properties) return event;
  if (onPreviewPage(event.properties)) return null;
  // A piece of a recording. The recorder already cleaned it (replay-mask.ts),
  // and it holds whole stylesheets, where a "/" at the start means nothing.
  const clean =
    event.event === "$snapshot"
      ? (part: Record<string, unknown>) => mapTexts(part, maskPreviewPaths) as Record<string, unknown>
      : cleanProperties;
  event.properties = clean(event.properties) as CaptureResult["properties"];
  if (event.$set) event.$set = clean(event.$set) as CaptureResult["$set"];
  if (event.$set_once) event.$set_once = clean(event.$set_once) as CaptureResult["$set_once"];
  return event;
}
