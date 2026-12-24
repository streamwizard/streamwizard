import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ConfirmDisconnectPanel } from "@/components/discord/viewer-link/done-panels";
import { loadViewerDisconnect } from "@/server/discord/viewer-link/viewer-link";

export const metadata: Metadata = { title: "Disconnect your Twitch account" };

export default async function ConfirmDisconnectPage() {
  const link = await loadViewerDisconnect();
  if ("goTo" in link) redirect(link.goTo);
  return <ConfirmDisconnectPanel id={link.id} name={link.name} />;
}
