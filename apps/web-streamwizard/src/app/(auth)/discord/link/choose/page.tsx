import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChoicePanel } from "@/components/discord/viewer-link/choice-panel";
import { loadViewerChoice } from "@/server/discord/viewer-link/viewer-link";

export const metadata: Metadata = { title: "Pick your Twitch account" };

export default async function ViewerChoicePage() {
  const choice = await loadViewerChoice();
  if ("goTo" in choice) redirect(choice.goTo);
  return <ChoicePanel {...choice} />;
}
