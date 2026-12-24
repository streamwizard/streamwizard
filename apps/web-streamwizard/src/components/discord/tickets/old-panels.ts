import { toast } from "sonner";

const inWords = new Intl.ListFormat("en");

/** For the panels that the bot couldn't post again after a subject changed. */
export function tellAboutOldPanels(names: readonly string[]): void {
  if (names.length > 0) toast.warning(`Discord still shows the old list on ${inWords.format(names)}. Open that panel here and save it again.`, { duration: 10_000 });
}
