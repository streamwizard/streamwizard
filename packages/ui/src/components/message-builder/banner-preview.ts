import { bannerWords, replaceVariables, type BannerElement, type BannerWords, type VariableDefinition } from "@repo/discord-message";

/** The words on a banner as Discord will show them, with an example for every variable. Null for a picture without words. */
export function previewWords(banner: BannerElement, themeId: string, variables: readonly VariableDefinition[]): BannerWords | null {
  const words = bannerWords(banner, { themeId });
  const samples = Object.fromEntries(variables.map(({ key, sample, plainSample }) => [key, plainSample ?? sample]));
  if (!words) return null;
  return { ...words, text: replaceVariables(words.text, samples), ...(words.subtitle && { subtitle: replaceVariables(words.subtitle, samples) }) };
}
