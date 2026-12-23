import { Suspense } from "react";
import { AppSidebar } from "@/components/layout/sidebar-app";
import { DashboardFrame } from "@/components/layout/dashboard-frame";
import { SidebarProvider } from "@repo/ui/components/ui/sidebar";
import { createClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import { ClipFolderProvider } from "@/providers/clips-provider";
import { ModalProvider } from "@/providers/modal-provider";
import { ClipFolderDialogProvider } from "@/providers/clip-folder-dialog-provider";
import { OnboardingModal } from "@/components/onboarding/onboarding-modal";
import { MarketingConsentGate } from "@/components/marketing-consent/marketing-consent-gate";
import { TwitchReconnectGate } from "@/components/shared/twitch/twitch-reconnect-gate";
import { LegacyOverlayUrlBanner } from "@/components/overlays/legacy-url-banner";
import { getClipFolders, getClipFolderClipCounts, countClipsByUserId } from "@repo/supabase/queries/clips/clips";
import { checkProductAccess } from "@repo/supabase/queries/subscriptions/subscriptions";
import { discordStatusDeps } from "@/server/discord/discord-status-deps";
import { getSessionPreferencesRow, getSessionUser } from "@/lib/session";
import { loadDashboardLayoutData } from "@/server/dashboard/layout-data";

export default async function layout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const supabase = await createClient();
  // getSessionUser and the preferences row are cached per request, so the
  // (protected) layout above and this one share the same two reads.
  const { user, folders, folderClipCounts, clipCount, onboardingCompleted, discordStatus, hasCloudObsAccess } =
    await loadDashboardLayoutData({
      getUser: getSessionUser,
      getPreferences: getSessionPreferencesRow,
      hasCloudObsAccess: () => checkProductAccess(supabase, "cloud_obs"),
      getFolders: async (userId) => (await getClipFolders(supabase, userId)).data,
      getFolderClipCounts: (userId) => getClipFolderClipCounts(supabase, userId),
      countClips: (userId) =>
        countClipsByUserId(supabase, userId).catch((error: unknown) => {
          reportError(error, "dashboard-layout.clip-count", { userId });
          return 0;
        }),
      ...discordStatusDeps(supabase),
    });

  return (
    <SidebarProvider>
      <OnboardingModal
        clipCount={clipCount}
        discordStatus={discordStatus}
        initialOnboardingCompleted={onboardingCompleted}
      />
      <ClipFolderProvider ClipFolders={folders}>
        <ModalProvider>
          <ClipFolderDialogProvider>
            <AppSidebar
              user={user}
              folders={folders}
              folderClipCounts={folderClipCounts}
              hasCloudObsAccess={hasCloudObsAccess}
              variant="inset"
            />
            <DashboardFrame
              banner={
                <>
                  <Suspense fallback={null}>
                    <TwitchReconnectGate userId={user.id} />
                  </Suspense>
                  <Suspense fallback={null}>
                    <LegacyOverlayUrlBanner userId={user.id} />
                  </Suspense>
                  <Suspense fallback={null}>
                    <MarketingConsentGate userId={user.id} onboardingCompleted={onboardingCompleted} />
                  </Suspense>
                </>
              }
            >
              {children}
            </DashboardFrame>
          </ClipFolderDialogProvider>
        </ModalProvider>
      </ClipFolderProvider>
    </SidebarProvider>
  );
}
