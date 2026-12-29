import { redirect } from "next/navigation";
import { Suspense } from "react";
import { createClient } from "@repo/supabase/next/server";
import {
  getLatestStreamForBroadcaster,
  getBroadcasterProfile,
  getStreamVideoId,
} from "@repo/supabase/queries/stream/analytics";
import { getClipSync } from "@repo/supabase/queries/clips/sync";
import { countOverlayScenes } from "@repo/supabase/queries/overlays/overlays";
import { hasAnyOverlayLoadedInObs } from "@repo/supabase/queries/overlays/obs-loads";
import { getSetupBlockerResponse } from "@repo/supabase/queries/users/setup-blocker";
import { isInternalEmail } from "@repo/posthog/server";
import type { User } from "@supabase/supabase-js";
import { reportError } from "@repo/sentry";
import { SetupChecklist } from "@/components/onboarding/setup-checklist";
import { SetupBlockerCard } from "@/components/onboarding/setup-blocker-card";
import { mayAskSetupBlocker, shouldAskSetupBlocker } from "@/lib/onboarding/setup-blocker";
import { getDiscordStatus } from "@/server/discord/discord-status";
import { discordStatusDeps } from "@/server/discord/discord-status-deps";
import { ClipDialogProvider } from "@/providers/clip-dialog-provider";
import { resolveBroadcasterId } from "@/lib/auth";
import { orNull } from "@/lib/or-null";
import { getSessionPreferencesRow, getSessionUser } from "@/lib/session";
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

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ onboarding?: string | string[] }> }) {
  // Every way in to the dashboard leads here (the login, the logo, an old
  // bookmark), so this is where someone who turned their numbers off goes on.
  if ((await getSessionPreferencesRow())?.show_stream_stats === false) {
    const { onboarding } = await searchParams;
    // Back from Discord halfway the setup wizard, which opens over any page.
    redirect(typeof onboarding === "string" ? `/dashboard/clips?onboarding=${encodeURIComponent(onboarding)}` : "/dashboard/clips");
  }

  const supabase = await createClient();
  const user = await getSessionUser();
  const broadcasterId = (await resolveBroadcasterId(supabase, user)) ?? "";

  const stream = await getLatestStreamForBroadcaster(supabase, broadcasterId);

  if (!stream?.stream_id) {
    const progress = await loadSetupProgress(supabase, user.id);
    const blocker = await setupBlockerState(supabase, user, progress);
    return (
      <div className="flex min-h-[calc(100dvh-8rem)] flex-col items-center justify-center gap-4">
        <SetupChecklist progress={{ ...progress, hasStreamed: false }} />
        {blocker.mayAsk && <SetupBlockerCard ask={blocker.ask} />}
      </div>
    );
  }

  // A new account that has streamed keeps a small checklist above its stats
  // until an overlay of theirs has loaded in OBS. Only new accounts: streamers
  // from before the OBS tick existed have no load on record, and the card is
  // for getting started, not a nag. The OBS read alone comes first, so anyone
  // past that step pays for one cheap query, not the whole checklist.
  const [profile, vod, setup] = await Promise.all([
    orNull(getBroadcasterProfile(supabase), "dashboard.broadcaster-profile", { userId: user.id }),
    orNull(getStreamVideoId(supabase, stream.stream_id).then((videoId) => ({ videoId })), "dashboard.stream-video", { userId: user.id }),
    isNewAccount(user.created_at)
      ? hasAnyOverlayLoadedInObs(supabase).then(async (obs) => {
          if (obs.loaded) return null;
          const progress = await loadSetupProgress(supabase, user.id, obs);
          return { progress, blocker: await setupBlockerState(supabase, user, progress) };
        })
      : null,
  ]);

  const broadcasterProfile: BroadcasterProfile | null = profile
    ? {
        username: profile.twitch_username,
        profileImageUrl: profile.profile_image_url,
        broadcasterType: profile.broadcaster_type as BroadcasterProfile["broadcasterType"],
      }
    : null;

  // A read that failed doesn't mean Twitch kept none.
  const hasNoVod = vod?.videoId === null;
  const isLive = stream.is_live;

  return (
    <div className="space-y-6">
      {setup && <SetupChecklist progress={{ ...setup.progress, hasStreamed: true }} compact />}
      {setup?.blocker.mayAsk && <SetupBlockerCard ask={setup.blocker.ask} />}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Stream Analytics</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Everything from your last broadcast.
          </p>
          {hasNoVod && !isLive && (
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

      <Suspense fallback={<StatsRowSkeleton />}>
        <StatsRow
          streamId={stream.stream_id}
          broadcasterId={broadcasterId}
          startedAt={stream.stream_started_at}
          endedAt={stream.stream_ended_at}
        />
      </Suspense>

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
              streamStartedAt={stream.stream_started_at}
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
 * Where an account stands on the "Get set up" checklist. A failed read shows
 * that step as not done rather than breaking the page.
 */
async function loadSetupProgress(
  supabase: ServerClient,
  userId: string,
  knownObs?: Awaited<ReturnType<typeof hasAnyOverlayLoadedInObs>>,
) {
  const [clipSync, overlays, obs, discordStatus] = await Promise.all([
    orNull(getClipSync(supabase, userId), "dashboard.setup-clip-sync", { userId }),
    countOverlayScenes(supabase, userId),
    knownObs ?? hasAnyOverlayLoadedInObs(supabase),
    getDiscordStatus(discordStatusDeps(supabase), userId),
  ]);
  if (overlays.error) reportError(overlays.error, "dashboard.setup-overlay-count", { userId });
  if (obs.error) reportError(obs.error, "dashboard.setup-obs-load", { userId });
  return {
    // Ticks on the first sync, even one that found no clips.
    clipsSynced: !!clipSync?.last_sync || (clipSync?.clip_count ?? 0) > 0,
    overlayCount: overlays.count,
    overlayInObs: obs.loaded,
    // A failed read says "not loaded", which is not the same as knowing it.
    obsReadFailed: !!obs.error,
    discordLinked: discordStatus !== "not_linked",
    discordJoined: discordStatus === "verified",
  };
}

/**
 * The "what's kept you from getting an overlay on stream?" card. `mayAsk`:
 * the account could get it, so the card stays mounted (a refresh after
 * answering keeps its help on screen). `ask`: show the question now. The
 * account rules come first, so only accounts that could get the card pay for
 * the read of their earlier answer. A failed read skips the card.
 */
async function setupBlockerState(
  supabase: ServerClient,
  user: User,
  progress: { overlayInObs: boolean; obsReadFailed: boolean },
): Promise<{ mayAsk: boolean; ask: boolean }> {
  const account = {
    accountCreatedAt: user.created_at,
    overlayInObs: progress.overlayInObs || progress.obsReadFailed,
    internal: isInternalEmail(user.email),
  };
  if (!mayAskSetupBlocker(account)) return { mayAsk: false, ask: false };
  try {
    const response = await getSetupBlockerResponse(supabase, user.id);
    return { mayAsk: true, ask: shouldAskSetupBlocker({ ...account, response }) };
  } catch (error) {
    reportError(error, "dashboard.setup-blocker", { userId: user.id });
    return { mayAsk: false, ask: false };
  }
}

const NEW_ACCOUNT_MS = 30 * 24 * 60 * 60_000;

function isNewAccount(createdAt: string): boolean {
  return Date.now() - Date.parse(createdAt) < NEW_ACCOUNT_MS;
}
