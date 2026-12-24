import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";
import { isUserAdmin } from "../queries/auth/roles";
import { getClipSync } from "../queries/clips/sync";
import { getActiveOutputKeysForUser, listActiveIngestKeysForUser } from "../queries/ingest/account-keys";
import { ingestKeyBelongsToUser } from "../queries/ingest/ingest";
import {
  createLiveSession,
  endLiveSessionForUser,
  getLiveSessionByWireId,
  isLiveSessionOpen,
  listOpenLiveSessionNodeIds,
  renewLiveSessionForUser,
} from "../queries/ingest/live-sessions";
import { endOpenIngestSessionsForLiveSession, getIngestSessionStateForNode } from "../queries/ingest/node-sessions";
import { claimIngestNodeByTokenHash, consumeIngestClaimToken, getIngestNodeById } from "../queries/ingest/nodes";
import { listLiveIngestNodes } from "../queries/ingest/regions";
import { getSrtPassphrasesForUser, setIngestKeySrtPassphrase } from "../queries/ingest/srt-passphrase";
import {
  hasIngestSessionSince,
  ingestKeyHasOpenSession,
  listOpenIngestSessionIdsForUser,
  listRecentIngestSessions,
} from "../queries/ingest/user-sessions";
import {
  deleteLiveDiagnostics,
  getLiveDiagnosticsByRef,
  listExistingLiveDiagnosticsRefs,
  listExpiredLiveDiagnostics,
  listLiveDiagnostics,
} from "../queries/live/diagnostics";
import { getLiveServerSideRows, listSceneSwitchEvents } from "../queries/live/server-side";
import { getInstanceByIdWithOwner, getInstanceObsWsPasswordFields } from "../queries/obs-nodes/instance-details";
import {
  getInstanceNode,
  getInstanceNodeApiUrl,
  getObsInstanceByIdForNode,
  getObsInstanceOwnerForNode,
  getUserLatestInstance,
  getUserRunningInstance,
  listUserInstanceNodes,
  pickAvailableNode,
  updateObsInstanceByContainerIdForNode,
} from "../queries/obs-nodes/instances";
import { claimNodeByTokenHash, consumeClaimToken, getNodeById, listInstancesByNodeWithOwner } from "../queries/obs-nodes/nodes";
import { issueCloudPluginToken, revokeCloudPluginToken } from "../queries/obs-plugin/cloud-plugin-tokens";
import {
  createPluginSession,
  endPluginSessionForInstance,
  getPluginInstanceByTokenHash,
  getPluginSessionByWireId,
  listActivePluginTokenHashes,
  listOpenPluginSessionNodeIds,
  renewPluginSessionForInstance,
} from "../queries/obs-plugin/plugin-sessions";
import { overlayItemBelongsToScene } from "../queries/overlays/overlays";
import { getOverviewStats, getPlatformStats } from "../queries/platform/stats";
import {
  getActivityFeedEvents,
  getBroadcasterProfile,
  getBulkStreamPeakViewers,
  getClipsByVideoId,
  getLastViewerSample,
  getLatestStreamForBroadcaster,
  getPastStreams,
  getStreamEvents,
  getStreamVideoId,
  getStreamViewerCounts,
} from "../queries/stream/analytics";
import { selectCreditsStream } from "../queries/stream/credits";
import { getLiveStreamOfUser } from "../queries/stream/live-status";
import {
  checkProductAccess,
  getPlanLimits,
  getPlanProductId,
  getProductAccess,
  getProductName,
  getSubscriptionLimits,
  getUserActiveSubscriptionId,
  getUserAssetQuotaMb,
  isActiveSubscriptionOfUser,
  usersWithPlan,
} from "../queries/subscriptions/subscriptions";
import { getTwitchScopes, getTwitchScopesByBroadcasterId } from "../queries/twitch/scopes";
import {
  getTwitchProfile,
  getTwitchUserIdByUserId,
  getTwitchUsernameByUserId,
  hasTwitchLogin,
} from "../queries/users/user";

type Client = SupabaseClient<Database>;
type Answer = { data: unknown; count?: number; error: unknown };

const FAILED: Answer = { data: null, error: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) };
const NO_ROW: Answer = { data: null, count: 0, error: null };
const NO_ROWS: Answer = { data: [], count: 0, error: null };

/** A client whose nth request gets `answer(n)`, whatever it asks for. */
function clientAnswering(answer: (request: number) => Answer): Client {
  let requests = 0;
  const query = (): unknown =>
    new Proxy(() => {}, {
      get: (_target, key) =>
        key === "then"
          ? (resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) =>
              Promise.resolve(answer(requests++)).then(resolve, reject)
          : query(),
      apply: () => query(),
    });
  return { from: query, rpc: query } as unknown as Client;
}

const ID = "11111111-0000-4000-8000-000000000001";
const many = (count: number, answer: Answer) => Array.from({ length: count }, () => answer);
const found = (data: unknown): Answer => ({ data, count: 0, error: null });

/**
 * The query, what "nothing there" looks like to it, what it answers then, and
 * for a query of several requests what the earlier ones find.
 */
const QUERIES: [run: (client: Client) => Promise<unknown>, empty: Answer, nothing: unknown, earlier?: Answer[]][] = [
  // Who may do what
  [(c) => isUserAdmin(c, ID), NO_ROW, false],
  [(c) => checkProductAccess(c, "cloud_obs"), found(false), false],
  [(c) => getProductAccess(c, "cloud_obs"), NO_ROWS, { canAccess: false, canInteract: false, status: "none", plan: null }],
  [(c) => getUserActiveSubscriptionId(c, ID, "cloud_obs"), NO_ROW, null],
  [(c) => usersWithPlan(c, [ID], "cloud_obs"), NO_ROWS, new Set()],
  [(c) => isActiveSubscriptionOfUser(c, ID, ID, "cloud_obs"), NO_ROW, false],
  [(c) => getSubscriptionLimits(c, ID, "cloud_obs"), NO_ROW, null],
  [(c) => getPlanLimits(c, "pro"), NO_ROW, null],
  [(c) => getPlanProductId(c, "pro"), NO_ROW, null],
  [(c) => getProductName(c, "cloud_obs"), NO_ROW, null],
  [(c) => getUserAssetQuotaMb(c, ID), NO_ROWS, null],
  [(c) => ingestKeyBelongsToUser(c, ID, ID), NO_ROW, false],
  [(c) => overlayItemBelongsToScene(c, ID, ID), NO_ROW, false],
  // The Twitch account
  [(c) => getTwitchScopes(c), NO_ROW, null],
  [(c) => getTwitchScopesByBroadcasterId(c, "1001"), NO_ROW, null],
  [(c) => getTwitchProfile(c), NO_ROW, null],
  [(c) => getTwitchUsernameByUserId(c, ID), NO_ROW, null],
  [(c) => getTwitchUserIdByUserId(c, ID), NO_ROW, null],
  [(c) => hasTwitchLogin(c, ID), NO_ROW, false],
  [(c) => getClipSync(c, ID), NO_ROW, null],
  // Cloud OBS and ingest nodes
  [(c) => getNodeById(c, ID), NO_ROW, null],
  [(c) => claimNodeByTokenHash(c, "hash"), NO_ROW, null],
  [(c) => consumeClaimToken(c, "hash", {} as never), NO_ROW, null],
  [(c) => listInstancesByNodeWithOwner(c, ID), NO_ROWS, [], [found([{ id: ID, user_id: ID }])]],
  [(c) => getIngestNodeById(c, ID), NO_ROW, null],
  [(c) => claimIngestNodeByTokenHash(c, "hash"), NO_ROW, null],
  [(c) => consumeIngestClaimToken(c, "hash", {} as never), NO_ROW, null],
  [(c) => getInstanceByIdWithOwner(c, ID), NO_ROW, null, [found({ id: ID, user_id: ID })]],
  [(c) => getInstanceObsWsPasswordFields(c, ID, ID), NO_ROW, null],
  [(c) => getInstanceNode(c, ID, ID), NO_ROW, null],
  [(c) => getInstanceNodeApiUrl(c, ID, ID), NO_ROW, null],
  [(c) => getObsInstanceByIdForNode(c, ID, ID), NO_ROW, null],
  [(c) => getObsInstanceOwnerForNode(c, ID, ID), NO_ROW, null],
  [(c) => updateObsInstanceByContainerIdForNode(c, "container", ID, { status: "stopped" }), NO_ROW, null],
  [(c) => getUserLatestInstance(c, ID), NO_ROW, null],
  [(c) => getUserRunningInstance(c, ID), NO_ROW, null],
  [(c) => listUserInstanceNodes(c, ID), NO_ROWS, []],
  [
    (c) => pickAvailableNode(c, async () => true),
    NO_ROWS,
    null,
    [found([{ id: ID, api_url: "http://node", max_instances: 1, max_encoder_sessions: null }])],
  ],
  // StreamWizard Live: sessions, nodes and keys
  [(c) => createLiveSession(c, {} as never), NO_ROWS, null],
  [(c) => renewLiveSessionForUser(c, "wire", ID, 600), NO_ROWS, null],
  [(c) => endLiveSessionForUser(c, "wire", ID), NO_ROW, null, [NO_ROWS]],
  [(c) => getLiveSessionByWireId(c, "wire"), NO_ROW, null],
  [(c) => isLiveSessionOpen(c, ID), NO_ROW, false],
  [(c) => listOpenLiveSessionNodeIds(c, ID), NO_ROWS, []],
  [(c) => listLiveIngestNodes(c), NO_ROWS, []],
  [(c) => listActiveIngestKeysForUser(c, ID), NO_ROWS, []],
  [(c) => getActiveOutputKeysForUser(c, ID), NO_ROWS, []],
  [(c) => getSrtPassphrasesForUser(c, ID), NO_ROWS, new Map()],
  [(c) => setIngestKeySrtPassphrase(c, ID, ID, null), NO_ROWS, false],
  [(c) => getIngestSessionStateForNode(c, ID, ID), NO_ROW, null],
  [(c) => endOpenIngestSessionsForLiveSession(c, ID, ID, new Date()), NO_ROWS, []],
  [(c) => listOpenIngestSessionIdsForUser(c, ID), NO_ROWS, []],
  [(c) => hasIngestSessionSince(c, ID, new Date()), NO_ROWS, false],
  [(c) => getLiveStreamOfUser(c, ID), NO_ROW, null],
  [(c) => listRecentIngestSessions(c, ID, 5), NO_ROWS, []],
  [(c) => ingestKeyHasOpenSession(c, ID, ID), NO_ROWS, false, [found([{ id: ID, started_at: "2026-01-01T00:00:00Z" }]), NO_ROWS]],
  // StreamWizard Live: diagnostics
  [(c) => listExpiredLiveDiagnostics(c, new Date(), 5), NO_ROWS, []],
  [(c) => deleteLiveDiagnostics(c, [ID]), NO_ROWS, undefined],
  [(c) => listExistingLiveDiagnosticsRefs(c, ["ref"]), NO_ROWS, []],
  [(c) => getLiveDiagnosticsByRef(c, "ref"), NO_ROW, null],
  [(c) => listLiveDiagnostics(c, {}, 5), NO_ROWS, []],
  [
    (c) => getLiveServerSideRows(c, ID, new Date(), new Date()),
    NO_ROWS,
    { liveSessions: [], ingestSessions: [], keyLabels: {} },
    many(2, NO_ROWS),
  ],
  [(c) => listSceneSwitchEvents(c, "1001", new Date(), new Date()), NO_ROWS, []],
  // The OBS plugin
  [(c) => getPluginInstanceByTokenHash(c, "hash"), NO_ROW, null],
  [(c) => listActivePluginTokenHashes(c), NO_ROWS, []],
  [(c) => createPluginSession(c, {} as never), NO_ROWS, null],
  [(c) => renewPluginSessionForInstance(c, "wire", ID, 600), NO_ROWS, null],
  [(c) => endPluginSessionForInstance(c, "wire", ID), NO_ROW, null, [NO_ROWS]],
  [(c) => getPluginSessionByWireId(c, "wire"), NO_ROW, null],
  [(c) => listOpenPluginSessionNodeIds(c, ID), NO_ROWS, []],
  [(c) => issueCloudPluginToken(c, ID, ID, "hash"), found(false), false],
  [(c) => revokeCloudPluginToken(c, ID, ID), found(false), false],
  // Streams
  [(c) => selectCreditsStream(c, "1001"), NO_ROW, null, [NO_ROW]],
  [(c) => selectCreditsStream(c, "1001", "stream"), NO_ROW, null, [NO_ROW]],
  [(c) => getLatestStreamForBroadcaster(c, "1001"), NO_ROW, null],
  [(c) => getPastStreams(c, "1001", { limit: 5 }), NO_ROWS, []],
  [(c) => getLastViewerSample(c, "stream"), NO_ROW, null],
  [(c) => getActivityFeedEvents(c, "stream", "1001"), NO_ROWS, []],
  [(c) => getBulkStreamPeakViewers(c, ["stream"]), NO_ROWS, new Map()],
  [(c) => getStreamViewerCounts(c, "stream"), NO_ROWS, []],
  [(c) => getStreamEvents(c, "stream"), NO_ROWS, []],
  [(c) => getBroadcasterProfile(c), NO_ROW, null],
  [(c) => getStreamVideoId(c, "stream"), NO_ROW, null],
  [(c) => getClipsByVideoId(c, "video"), NO_ROWS, []],
  // Admin numbers
  [
    (c) => getOverviewStats(c),
    NO_ROWS,
    { liveStreamers: [], viewerCounts: new Map(), clips: 0, failedClipSyncs: 0, activeOverlayScenes: 0, enabledCommands: 0 },
    many(5, found([{ broadcaster_id: "1001" }])),
  ],
  [(c) => getPlatformStats(c).then((stats) => stats.lastClipSyncAt), NO_ROW, null, many(13, NO_ROW)],
];

// `isUserAdmin(c, ID)`, out of `(c) => isUserAdmin(c, ID)`.
const table = QUERIES.map((query) => [query[0].toString().replace(/^\(c\)\s*=>\s*/, ""), ...query] as const);

describe("a query that fails throws, and answers empty only when there is nothing", () => {
  it.each(table)("%s", async (_name, run, empty, nothing, earlier = []) => {
    expect(await run(clientAnswering(() => empty))).toEqual(nothing);
    // Each of its requests in turn, with the ones before it going well.
    for (let failing = 0; failing <= earlier.length; failing++) {
      const client = clientAnswering((request) => (request === failing ? FAILED : (earlier[request] ?? empty)));
      await expect(run(client)).rejects.toMatchObject({ code: "57014" });
    }
  });
});
