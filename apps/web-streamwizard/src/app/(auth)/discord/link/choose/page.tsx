import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChoicePanel } from "@/components/discord/viewer-link/choice-panel";
import { loadViewerChoice } from "@/server/discord/viewer-link/viewer-link";

export const metadata: Metadata = { title: "Pick your Twitch account" };

// Reads a cookie. Said here, because the loader below catches what Next throws to find that out.
export const dynamic = "force-dynamic";

export default async function ViewerChoicePage() {
  const choice = await loadViewerChoice();
  if ("goTo" in choice) redirect(choice.goTo);
  return <ChoicePanel {...choice} />;
}
