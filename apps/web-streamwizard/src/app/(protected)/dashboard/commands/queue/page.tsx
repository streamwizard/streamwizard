import type { Metadata } from "next";
import { Queue } from "@/components/queue/queue";
import { getPageAuthContext } from "@/lib/auth";
import { loadQueuePage } from "@/server/commands/queue";

export const metadata: Metadata = { title: "Queue" };

export default async function QueuePage() {
  return <Queue fromPage={await loadQueuePage(await getPageAuthContext())} />;
}
