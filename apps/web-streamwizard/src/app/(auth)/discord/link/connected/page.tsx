import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ConnectedPanel } from "@/components/discord/viewer-link/done-panels";
import { VIEWER_PAGES } from "@/server/discord/viewer-link/paths";
import { readStep } from "@/server/discord/viewer-link/step";

export const metadata: Metadata = { title: "Twitch connected" };

export default async function ViewerConnectedPage() {
  // Gone after ten minutes: then this is the page to connect again.
  const done = await readStep("connected");
  if (!done) redirect(VIEWER_PAGES.link);
  return <ConnectedPanel name={done.name} isNew={done.isNew} />;
}
