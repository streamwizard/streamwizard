import type { Metadata } from "next";
import { RefreshOnReturn } from "@/components/shared/refresh-on-return";
import { Timers } from "@/components/timers/timers";
import { getPageAuthContext } from "@/lib/auth";
import { loadTimersPage } from "@/server/commands/timers";

export const metadata: Metadata = { title: "Timers" };

export default async function TimersPage() {
  const data = await loadTimersPage(await getPageAuthContext());
  return (
    <>
      {/* What a timer waits for changes while they stream. */}
      <RefreshOnReturn everyMinute={data.isLive} />
      <Timers {...data} />
    </>
  );
}
