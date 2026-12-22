import { LIMITS } from "@/lib/cms/draft";

// Find and replace changes many fields at once, most of them out of sight. So it
// asks here first which ones would get longer than they can be.

/** A text field outside the editors that find and replace covers, by its name on screen. */
export interface PlainField {
  label: string;
  value: string;
}

export interface OverLimit {
  label: string;
  length: number;
  max: number;
}

const FIELD_LIMITS: Record<string, number> = {
  Title: LIMITS.title,
  Summary: LIMITS.summary,
  Excerpt: LIMITS.excerpt,
  "SEO title": LIMITS.seoTitle,
  "Meta description": LIMITS.seoDescription,
};

/** How long a field can get, or null for one without a limit. */
function limitOf(label: string): number | null {
  if (/^Section \d+ title$/.test(label)) return LIMITS.sectionTitle;
  if (/^Prerequisite \d+$/.test(label)) return LIMITS.prerequisite;
  return FIELD_LIMITS[label] ?? null;
}

/** The fields that `replace` would make longer than they can be. One it shortens is never in the way. */
export function overLimitAfter(fields: PlainField[], replace: (text: string) => string): OverLimit[] {
  return fields.flatMap(({ label, value }) => {
    const max = limitOf(label);
    const { length } = replace(value);
    return max !== null && length > max && length > value.length ? [{ label, length, max }] : [];
  });
}
