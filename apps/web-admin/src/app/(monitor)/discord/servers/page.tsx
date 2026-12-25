import type { Metadata } from "next";
import { StreamerServersView } from "@/components/discord/servers/streamer-servers-view";
import { loadStreamerServers } from "@/lib/discord/streamer-servers";

export const metadata: Metadata = { title: "Streamer servers" };
export const dynamic = "force-dynamic";

export default async function StreamerServersPage() {
  return <StreamerServersView {...await loadStreamerServers()} />;
}
