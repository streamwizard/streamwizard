import type { Metadata } from "next";
import { Queue } from "@/components/queue/queue";
import { getPageAuthContext } from "@/lib/auth";
import { loadQueuePage } from "@/server/commands/queue";
import { loadQueueDiscord } from "@/server/commands/queue-discord";

export const metadata: Metadata = { title: "Queue" };

export default async function QueuePage() {
  const ctx = await getPageAuthContext();
  const [fromPage, inDiscord] = await Promise.all([loadQueuePage(ctx), loadQueueDiscord(ctx)]);
  return <Queue fromPage={fromPage} inDiscord={inDiscord} />;
}
