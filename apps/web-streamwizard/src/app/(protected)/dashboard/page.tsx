import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@repo/supabase/next/server";
import {
  getLatestStreamForBroadcaster,
  getBroadcasterProfile,
  getStreamVideoId,
} from "@repo/supabase/queries/stream/analytics";
import { getUserPreferences } from "@repo/supabase/queries/users/user";
import { countClipsByUserId } from "@repo/supabase/queries/clips/clips";
import { countOverlayScenes } from "@repo/supabase/queries/overlays/overlays";
import { hasAnyOverlayLoadedInObs } from "@repo/supabase/queries/overlays/obs-loads";
import { reportError } from "@repo/sentry";
import { SetupChecklist } from "@/components/onboarding/setup-checklist";
import { ClipDialogProvider } from "@/providers/clip-dialog-provider";
import { resolveBroadcasterId } from "@/lib/auth";
import { BroadcasterProfileStrip } from "@/components/stream/broadcaster-profile-strip";
import { StatsRow } from "@/components/stream/stats-row";
import { RecentClipsSection } from "@/components/stream/recent-clips-section";
import { ViewerChartSection } from "@/components/stream/viewer-chart-section";
import { HourlyStatsSection } from "@/components/stream/hourly-stats-section";
import { CategoryStatsSection } from "@/components/stream/category-stats-section";
import { ActivityFeedSection } from "@/components/stream/activity-feed-section";
import { RecentStreams } from "@/components/stream/recent-streams";
import { StreamInfoPanel } from "@/components/stream/stream-info-panel";
import {
  StatsRowSkeleton,
  ChartSkeleton,
  HourlyStatsSkeleton,
  CategoryStatsSkeleton,
  FeedSkeleton,
  ListSkeleton,
} from "@/components/stream/dashboard-skeletons";
import type { BroadcasterProfile } from "@/types/stream-analytics";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Dashboard — Stream Analytics",
  description: "Your stream, broken down. Viewers, clips, activity — all of it.",
};

export default async function DashboardPage() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();

  if (error || !data.user) redirect("/login");

  const broadcasterId = (await resolveBroadcasterId(supabase, data.user)) ?? "";

  const [stream, prefs] = await Promise.all([
    getLatestStreamForBroadcaster(supabase, broadcasterId),
    getUserPreferences(supabase),
  ]);

  if (!stream?.stream_id) {
    const progress = await loadSetupProgress(supabase, data.user.id);
    return (
      <div className="flex min-h-[calc(100dvh-8rem)] flex-col items-center justify-center">
        <SetupChecklist {...progress} hasStreamed={false} />
      </div>
    );
  }

  const [profile, videoId] = await Promise.all([
    getBroadcasterProfile(supabase),
    getStreamVideoId(supabase, stream.stream_id),
  ]);

  const broadcasterProfile: BroadcasterProfile | null = profile
    ? {
        username: profile.twitch_username,
        profileImageUrl: profile.profile_image_url,
        broadcasterType: profile.broadcaster_type as BroadcasterProfile["broadcasterType"],
      }
    : null;

  const hasVod = !!videoId;
  const isLive = stream.is_live;
  const showStats = prefs?.show_stream_stats ?? true;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Stream Analytics</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Everything from your last broadcast.
          </p>
          {!hasVod && !isLive && (
            <p className="mt-2 max-w-prose text-sm text-muted-foreground">
              Twitch didn&apos;t keep a VOD for this stream, so there&apos;s no replay to scrub through. Stats, clips
              and the activity feed are all still here.
            </p>
          )}
        </div>
        {broadcasterProfile && (
          <div className="flex items-center gap-2 sm:shrink-0">
            <BroadcasterProfileStrip profile={broadcasterProfile} />
            {isLive && (
              <span className="flex items-center gap-1.5 rounded-full bg-green-500/15 px-2.5 py-1 text-xs font-semibold text-green-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-400" />
                LIVE
              </span>
            )}
          </div>
        )}
      </div>

      {showStats && (
        <Suspense fallback={<StatsRowSkeleton />}>
          <StatsRow
            streamId={stream.stream_id}
            broadcasterId={broadcasterId}
            startedAt={stream.stream_started_at}
            endedAt={stream.stream_ended_at}
          />
        </Suspense>
      )}

      <div className="grid gap-4 lg:grid-cols-[65%_35%]">
        <div className="flex min-w-0 flex-col gap-4">
          <Suspense fallback={<ChartSkeleton />}>
            <ViewerChartSection streamId={stream.stream_id} broadcasterId={broadcasterId} />
          </Suspense>

          {stream.stream_started_at && (
            <Suspense fallback={<HourlyStatsSkeleton />}>
              <HourlyStatsSection
                streamId={stream.stream_id}
                broadcasterId={broadcasterId}
                streamStartedAt={stream.stream_started_at}
              />
            </Suspense>
          )}

          <Suspense fallback={<CategoryStatsSkeleton />}>
            <CategoryStatsSection streamId={stream.stream_id} broadcasterId={broadcasterId} />
          </Suspense>

          <Suspense fallback={<FeedSkeleton />}>
            <ActivityFeedSection
              streamId={stream.stream_id}
              broadcasterId={broadcasterId}
              isLive={isLive}
            />
          </Suspense>

          <Suspense fallback={<ListSkeleton />}>
            <RecentStreams
              broadcasterId={broadcasterId}
              excludeStreamId={stream.stream_id}
            />
          </Suspense>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <StreamInfoPanel
            currentTitle={stream.title}
            currentCategory={stream.category_name}
            currentGameId={stream.category_id}
          />
        </div>
      </div>

      <ClipDialogProvider>
        <Suspense fallback={<ListSkeleton />}>
          <RecentClipsSection broadcasterId={broadcasterId} compact />
        </Suspense>
      </ClipDialogProvider>
    </div>
  );
}

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Where a new account stands on the "Get set up" checklist. A failed count
 * shows that step as not done rather than breaking the page.
 */
async function loadSetupProgress(supabase: ServerClient, userId: string) {
  const [clipCount, overlays, obs] = await Promise.all([
    countClipsByUserId(supabase, userId).catch((error: unknown) => {
      reportError(error, "dashboard.setup-clip-count", { userId });
      return 0;
    }),
    countOverlayScenes(supabase, userId),
    hasAnyOverlayLoadedInObs(supabase),
  ]);
  if (overlays.error) reportError(overlays.error, "dashboard.setup-overlay-count", { userId });
  if (obs.error) reportError(obs.error, "dashboard.setup-obs-load", { userId });
  return { clipCount, overlayCount: overlays.count, overlayInObs: obs.loaded };
}
