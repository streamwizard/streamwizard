import { cookies } from "next/headers";
import { requireAdminSession } from "@/lib/auth/admin-session";
import { MonitorHeader } from "@/components/layout/monitor-header";
import { MonitorSidebar } from "@/components/layout/monitor-sidebar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { NewVersionNotice } from "@/components/layout/new-version-notice";
import { NavTabs } from "@/components/shared/page/page-tabs";
import { CrumbsProvider } from "@/lib/nav/crumbs";
import { SidebarInset, SidebarProvider } from "@repo/ui/components/ui/sidebar";
import { RefreshIntervalProvider } from "@/providers/refresh-interval-context";
import { TimeRangeProvider } from "@/providers/time-range-context";
import { BandwidthUnitProvider } from "@/providers/bandwidth-unit-context";
import { DASHBOARD_COOKIE } from "@/lib/dashboard-prefs";
import { homeEnv } from "@/lib/home-env";
import { getDiscordSetupGaps } from "@/lib/discord/setup-status";

export default async function MonitorLayout({ children }: { children: React.ReactNode }) {
  // Admin role + strong session (TOTP verified this session). Weak
  // sessions are bounced to /auth/verify or /auth/setup by the helper.
  const session = await requireAdminSession();

  // Restore the dashboard chrome settings persisted from a previous visit, so
  // the first render already reflects them (no post-hydration flash). The
  // providers parse these raw cookie strings client-side.
  const cookieStore = await cookies();
  const initialRange = cookieStore.get(DASHBOARD_COOKIE.timeRange)?.value;
  const initialInterval = cookieStore.get(DASHBOARD_COOKIE.refreshInterval)?.value;
  const initialUnit = cookieStore.get(DASHBOARD_COOKIE.bandwidthUnit)?.value;
  // Written by the sidebar itself; collapsed stays collapsed across visits.
  const sidebarOpen = cookieStore.get("sidebar_state")?.value !== "false";

  // "Not set up" badges (sidebar and tab row) for Discord features missing a channel.
  const notSetUp = [...(await getDiscordSetupGaps())];

  return (
    <TimeRangeProvider initialRange={initialRange}>
      <RefreshIntervalProvider initialInterval={initialInterval}>
        <BandwidthUnitProvider initialUnit={initialUnit}>
          <SidebarProvider defaultOpen={sidebarOpen}>
            <CrumbsProvider>
              <MonitorSidebar userEmail={session.email} notSetUp={notSetUp} />
              {/* SidebarInset is the <main>. min-w-0 keeps wide content from
                  pushing the page sideways; overflow-x-clip (not auto) so sticky
                  bars inside a page still stick to the viewport. The bottom
                  padding on phones clears the fixed bottom bar. */}
              <SidebarInset className="min-w-0">
                <MonitorHeader envLabel={homeEnv()} />
                <div className="min-w-0 flex-1 overflow-x-clip p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:p-6">
                  <div data-admin-menu>
                    <NavTabs notSetUp={notSetUp} />
                  </div>
                  {children}
                </div>
              </SidebarInset>
              <MobileBottomNav />
              <NewVersionNotice />
            </CrumbsProvider>
          </SidebarProvider>
        </BandwidthUnitProvider>
      </RefreshIntervalProvider>
    </TimeRangeProvider>
  );
}
