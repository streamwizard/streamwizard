import type { Metadata } from "next";
import { Commands } from "@/components/commands/commands";
import { getPageAuthContext } from "@/lib/auth";
import { loadCommandsPage } from "@/server/commands/load";

export const metadata: Metadata = { title: "Commands" };

export default async function CommandsPage() {
  return <Commands {...await loadCommandsPage(await getPageAuthContext())} />;
}
