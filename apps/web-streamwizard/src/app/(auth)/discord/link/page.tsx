import type { Metadata } from "next";
import { ConnectPanel } from "@/components/discord/viewer-link/connect-panel";

export const metadata: Metadata = { title: "Connect Twitch to your Discord" };

interface ViewerLinkPageProps {
  searchParams: Promise<{ result?: string | string[] }>;
}

export default async function ViewerLinkPage({ searchParams }: ViewerLinkPageProps) {
  return <ConnectPanel result={(await searchParams).result} />;
}
