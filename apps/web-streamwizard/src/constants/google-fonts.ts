import { isUploadedFontRef, UPLOADED_FONT_PREFIX } from "@repo/ui/overlay";

/**
 * Offline fallback when metadata fetch fails (subset of fonts.google.com).
 * The editor loads the full catalog via `getGoogleFontsCatalog()` in `src/lib/overlays/google-fonts-catalog.ts`.
 */
export const FALLBACK_GOOGLE_FONT_FAMILIES = [
  "Inter",
  "Roboto",
  "Open Sans",
  "Lato",
  "Montserrat",
  "Poppins",
  "Raleway",
  "Nunito",
  "Merriweather",
  "Playfair Display",
  "Oswald",
  "Rubik",
  "Work Sans",
  "Noto Sans",
  "Source Sans 3",
  "Ubuntu",
  "Barlow",
  "Fira Sans",
  "Manrope",
  "DM Sans",
  "Space Grotesk",
  "Outfit",
  "Sora",
  "Lexend",
  "Bebas Neue",
  "Anton",
  "Permanent Marker",
  "JetBrains Mono",
] as const;

/** @deprecated Use `FALLBACK_GOOGLE_FONT_FAMILIES` or `getGoogleFontsCatalog()`. */
export const GOOGLE_FONT_FAMILIES = FALLBACK_GOOGLE_FONT_FAMILIES;

/**
 * Popular fonts shown in the picker before the user searches.
 * The full catalog loads in the background for debounced search.
 */
export const FEATURED_GOOGLE_FONT_FAMILIES = FALLBACK_GOOGLE_FONT_FAMILIES;

/** Any Google Font family string validated for storage and CSS. */
export type GoogleFontFamily = string;

const fontNameUnsafe = /[<>]/;

/**
 * Safe to persist and pass to the font proxy (`@repo/fonts`).
 * Does not verify the name exists on Google (invalid names simply won’t load).
 */
export function isValidGoogleFontFamilyName(value: string): boolean {
  const t = value.trim();
  if (t.startsWith(UPLOADED_FONT_PREFIX)) return isUploadedFontRef(t);
  if (t.length < 1 || t.length > 200) return false;
  if (fontNameUnsafe.test(t)) return false;
  return /^[\p{L}\p{M}\p{N}\s'+\-.,&()]+$/u.test(t);
}

/** @deprecated Use `isValidGoogleFontFamilyName`. */
export function isGoogleFontFamily(value: string): value is GoogleFontFamily {
  return isValidGoogleFontFamilyName(value);
}

export const DEFAULT_GOOGLE_FONT_FAMILY: GoogleFontFamily = "Inter";
