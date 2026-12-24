import type { Metadata } from "next";
import { DisconnectPanel } from "@/components/discord/viewer-link/disconnect-panel";

export const metadata: Metadata = { title: "Disconnect Twitch from your Discord" };

interface ViewerDisconnectPageProps {
  searchParams: Promise<{ result?: string | string[] }>;
}

export default async function ViewerDisconnectPage({ searchParams }: ViewerDisconnectPageProps) {
  return <DisconnectPanel result={(await searchParams).result} />;
}
