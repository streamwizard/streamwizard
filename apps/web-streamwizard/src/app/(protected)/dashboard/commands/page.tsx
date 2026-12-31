import type { Metadata } from "next";
import { Commands } from "@/components/commands/commands";
import { RefreshOnReturn } from "@/components/shared/refresh-on-return";
import { getPageAuthContext } from "@/lib/auth";
import { loadCommandsPage } from "@/server/commands/load";

export const metadata: Metadata = { title: "Commands" };

export default async function CommandsPage() {
  const data = await loadCommandsPage(await getPageAuthContext());
  return (
    <>
      {/* A workflow may have changed in another tab, and its command with it. */}
      <RefreshOnReturn />
      <Commands {...data} />
    </>
  );
}
