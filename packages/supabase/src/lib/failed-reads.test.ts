import { describe, expect, it } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";
import { deleteAssetFolder, listAssetFolders, moveAssetsToFolder, renameAssetRow, updateAssetFolder } from "../queries/assets/folders";
import { listAssetUses } from "../queries/assets/uses";
import { isUserAdmin } from "../queries/auth/roles";
import { getClipFolderClipCounts } from "../queries/clips/clips";
import { hideGoneClips, listClipsToLookUp } from "../queries/clips/gone-clips";
import { getClipSync } from "../queries/clips/sync";
import {
  claimAlertPosts,
  getAlertTarget,
  getLatestAlertPost,
  listActiveTargetsOf,
  listAlertTargets,
  listFollowedChannels,
  listOpenAlertPosts,
  listTargetBroadcasterIds,
  moveAlertPost,
  openAlertPost,
} from "../queries/discord/servers/alerts";
import { listServersToDelete, listServersToLeave, syncEndedServers } from "../queries/discord/servers/cleanup";
import {
  claimClipPosts,
  getClipRule,
  getClipToPost,
  listActiveClipRules,
  listClipRules,
  listClipsShortOfViews,
  listClipsToPost,
  listPostedClips,
  openClipPost,
} from "../queries/discord/servers/clips";
import {
  getInviteStats,
  listInviteLinks,
  nameInviteLink,
  recordInviteCrowd,
  recordInviteJoin,
  recordInviteLeave,
  recordMissedLeaves,
  saveInviteSnapshot,
} from "../queries/discord/servers/invites";
import { countLimitUsage, getDiscordLimitsForUser } from "../queries/discord/servers/limits";
import { listOpenLiveRoleGrants } from "../queries/discord/servers/live-role-grants";
import {
  claimMessageSchedules,
  createMessageSchedule,
  getMessageSchedule,
  listMessageSchedules,
  updateMessageSchedule,
} from "../queries/discord/servers/message-schedules";
import { listProblems } from "../queries/discord/servers/problems";
import { claimRecapPosts, saveRecapPart } from "../queries/discord/servers/recap";
import { syncMemberGrants } from "../queries/discord/servers/role-grant-members";
import {
  claimRoleGrants,
  finishGivingRole,
  finishTakingRole,
  isRoleStillWanted,
  startGivingRole,
} from "../queries/discord/servers/role-grant-worker";
import { listReservedRoleIds } from "../queries/discord/servers/reserved-roles";
import { applyTwitchAnswers, endRoleGrants, redeemRewardRole, requestLiveRole } from "../queries/discord/servers/role-grants";
import { findOwnRoleChanges } from "../queries/discord/servers/role-marks";
import { getRoleRule, listActiveRewardRules, listRoleRules, updateRoleRule } from "../queries/discord/servers/role-rules";
import {
  claimStaleScheduleEvent,
  listScheduleEvents,
  listScheduleEventsToRemove,
  openScheduleEvent,
} from "../queries/discord/servers/schedule";
import {
  getServer,
  getServerBlock,
  getServerOfUser,
  getServerState,
  listActiveServerIds,
  listActiveServers,
  listAllServers,
  listBlockedServers,
  listServersOfUser,
  markServerReturned,
  setAccessLost,
} from "../queries/discord/servers/servers";
import { getServerSettings, updateServerSettings } from "../queries/discord/servers/settings";
import { listStatChannels, listStatChannelsToUpdate } from "../queries/discord/servers/stat-channels";
import { getTicketPanel, listTicketPanels, recordTicketPanelPost, updateTicketPanel } from "../queries/discord/servers/ticket-panels";
import {
  addServerViewer,
  claimServerViewers,
  countServerViewers,
  findLinkedViewer,
  getViewerLink,
  syncServerViewers,
} from "../queries/discord/servers/viewers";
import { findWorkflowMessage } from "../queries/discord/servers/workflow-messages";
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
import { saveTicketCategory } from "../queries/tickets/save-category";
import { claimStaleWarning, listOpenTicketsForSweep } from "../queries/tickets/sweep";
import { setTicketMessages } from "../queries/tickets/tickets";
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
const DUPLICATE: Answer = { data: null, error: { code: "23505" } };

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

const SERVER = { guild_id: "guild", user_id: ID, added_by_discord_user_id: "5", access_lost_at: null, discord_server_settings: {} };
const CLIP_RULE = { userId: ID, rule: { id: ID, scope: "all", min_views: 1, post_from: "2027-01-01T00:00:00Z" } } as never;
const CLAIMED = { id: ID, already_had: false, grant_days: null, expires_at: null, claimed_at: "2027-01-01T00:00:00Z", updated_at: "2027-01-01T00:00:00Z" };
const GIVE = { ...CLAIMED, state: "give" } as never;
const TAKE = { ...CLAIMED, state: "take" } as never;
const REDEMPTION = { redemptionId: ID, rule: { id: ID }, twitchUserId: "1001" };
const NEW_SCHEDULE = { message_id: ID, next_run_at: "2027-01-01T00:00:00Z", every_minutes: 1440, timezone: "UTC" } as never;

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
  // The media library's folders
  [(c) => listAssetFolders(c, ID), NO_ROWS, []],
  [(c) => updateAssetFolder(c, { id: ID, userId: ID, change: { name: "Alerts" } }), NO_ROWS, false],
  [(c) => deleteAssetFolder(c, { id: ID, userId: ID }), found(false), false],
  [(c) => listAssetUses(c, { userId: ID, assetIds: [ID] }), NO_ROWS, []],
  [(c) => moveAssetsToFolder(c, { assetIds: [ID], userId: ID, folderId: null }), NO_ROWS, undefined],
  [(c) => renameAssetRow(c, { id: ID, userId: ID, fileName: "clip.png" }), NO_ROWS, false],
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
  [(c) => listClipsToLookUp(c, ID, { before: new Date(), madeBefore: new Date(), limit: 10 }), NO_ROWS, []],
  [(c) => hideGoneClips(c, ID, ["clip"], new Date()), NO_ROWS, undefined],
  [(c) => getClipFolderClipCounts(c), NO_ROWS, {}],
  // Streamers' Discord servers: which there are and what they may do
  [(c) => getServerState(c, "guild"), NO_ROW, null, [found(SERVER), NO_ROW, NO_ROW]],
  [(c) => getServer(c, "guild"), NO_ROW, null],
  [(c) => getServerOfUser(c, ID, "guild"), NO_ROW, null],
  [(c) => listActiveServerIds(c, "alerts"), NO_ROWS, new Set()],
  [(c) => listActiveServers(c), NO_ROWS, [], [found([SERVER])]],
  [(c) => listServersOfUser(c, ID), NO_ROWS, [], [NO_ROWS]],
  [(c) => listAllServers(c), NO_ROWS, [], [NO_ROWS]],
  [(c) => markServerReturned(c, { guildId: "guild", name: "Server", iconHash: null }), NO_ROW, "unknown", [found(SERVER)]],
  [(c) => setAccessLost(c, "guild", true), NO_ROW, false, [found(SERVER)]],
  [(c) => getServerBlock(c, "guild"), NO_ROW, null],
  [(c) => listBlockedServers(c), NO_ROWS, []],
  [(c) => getDiscordLimitsForUser(c, ID), found({ max_servers: 1 }), { max_servers: 1 }],
  [(c) => countLimitUsage(c, { guildId: "guild", userId: ID }, "max_clip_rules"), NO_ROW, 0],
  [(c) => getServerSettings(c, "guild"), NO_ROW, null],
  [(c) => updateServerSettings(c, "guild", {}), NO_ROW, null, [found({})]],
  [(c) => listProblems(c, "guild"), NO_ROWS, []],
  [(c) => syncEndedServers(c), NO_ROWS, { ended: [], returned: [] }, [NO_ROWS]],
  [(c) => listServersToLeave(c, new Date()), NO_ROWS, [], [NO_ROWS]],
  [(c) => listServersToDelete(c, new Date()), NO_ROWS, []],
  // Streamers' Discord servers: what goes out there
  [(c) => listAlertTargets(c, "guild"), NO_ROWS, []],
  [(c) => getAlertTarget(c, "guild", ID), NO_ROW, null],
  [(c) => listActiveTargetsOf(c, "1001"), NO_ROWS, [], [found([SERVER])]],
  [(c) => listFollowedChannels(c), NO_ROWS, new Map(), [NO_ROWS]],
  [(c) => listTargetBroadcasterIds(c), NO_ROWS, []],
  [(c) => getLatestAlertPost(c, ID), NO_ROW, null],
  [(c) => openAlertPost(c, {} as never, {} as never), NO_ROW, null],
  [(c) => moveAlertPost(c, {} as never, {} as never), NO_ROW, null],
  [(c) => claimAlertPosts(c), NO_ROWS, []],
  [(c) => listOpenAlertPosts(c), NO_ROWS, []],
  [(c) => listOpenAlertPosts(c, ["1001"]), NO_ROWS, []],
  [(c) => listClipRules(c, "guild"), NO_ROWS, []],
  [(c) => getClipRule(c, "guild", ID), NO_ROW, null],
  [(c) => listActiveClipRules(c), NO_ROWS, [], [NO_ROWS]],
  [(c) => listClipsToPost(c, CLIP_RULE), NO_ROWS, [], [found([{ twitch_clip_id: "clip" }]), NO_ROWS]],
  [(c) => listClipsShortOfViews(c, CLIP_RULE), NO_ROWS, [], [found([{ twitch_clip_id: "clip" }]), NO_ROWS]],
  [(c) => listPostedClips(c, "guild"), NO_ROWS, []],
  [(c) => getClipToPost(c, "clip"), NO_ROW, null],
  [(c) => openClipPost(c, {} as never, "clip"), NO_ROW, null],
  [(c) => claimClipPosts(c), NO_ROWS, []],
  [(c) => saveRecapPart(c, { guildId: "guild", streamId: "stream" }), NO_ROW, undefined],
  [(c) => claimRecapPosts(c), NO_ROWS, []],
  [(c) => listScheduleEvents(c, "guild"), NO_ROWS, []],
  [(c) => openScheduleEvent(c, { guild_id: "guild", twitch_segment_id: "segment" }, "2027-01-01T00:00:00Z"), NO_ROW, null],
  [(c) => claimStaleScheduleEvent(c, { guild_id: "guild", twitch_segment_id: "segment" }, new Date()), NO_ROWS, false],
  [(c) => listScheduleEventsToRemove(c), NO_ROWS, [], [NO_ROWS]],
  [(c) => listStatChannels(c, "guild"), NO_ROWS, []],
  [(c) => listStatChannelsToUpdate(c, new Date()), NO_ROWS, [], [found([SERVER]), NO_ROWS]],
  // Streamers' Discord servers: viewers and their roles
  [(c) => getViewerLink(c, { discordUserId: "5" }), NO_ROW, null],
  [(c) => findLinkedViewer(c, ID, { twitchUserId: "1001" }), NO_ROWS, null, [found([SERVER])]],
  [(c) => addServerViewer(c, "guild", "5"), NO_ROW, false, [found({})]],
  [(c) => syncServerViewers(c, "guild", ["5"], new Date()), NO_ROWS, { joined: [], left: [] }, [NO_ROWS, found([{ discord_user_id: "5" }])]],
  [(c) => claimServerViewers(c), NO_ROWS, []],
  [(c) => countServerViewers(c, "guild"), NO_ROW, 0],
  [(c) => listRoleRules(c, "guild"), NO_ROWS, []],
  [(c) => listReservedRoleIds(c, "guild"), NO_ROWS, []],
  [(c) => getRoleRule(c, "guild", ID), NO_ROW, null],
  [(c) => listActiveRewardRules(c, ID), NO_ROWS, [], [found([SERVER])]],
  [(c) => updateRoleRule(c, "guild", ID, {}), NO_ROW, null],
  [(c) => findOwnRoleChanges(c, { guildId: "guild", discordUserId: "5", roleIds: ["1"] }), NO_ROWS, new Set()],
  [(c) => requestLiveRole(c, { guildId: "guild", streamId: "stream", discordUserId: "5", roleId: "1" }), NO_ROW, undefined, [NO_ROW]],
  [(c) => listOpenLiveRoleGrants(c), NO_ROWS, []],
  [
    (c) => applyTwitchAnswers(c, "guild", [{ rule: { id: ID, role_id: "1" }, discordUserId: "5", twitchUserId: "1001", applies: true }]),
    NO_ROWS,
    undefined,
    [NO_ROWS],
  ],
  [(c) => redeemRewardRole(c, REDEMPTION), found("opened"), "opened"],
  [(c) => endRoleGrants(c, { guildId: "guild" }), found(0), 0],
  [(c) => syncMemberGrants(c, "guild", ["5"], new Date()), NO_ROWS, undefined],
  [(c) => claimRoleGrants(c), NO_ROWS, []],
  [(c) => isRoleStillWanted(c, TAKE), NO_ROWS, false],
  [(c) => startGivingRole(c, GIVE, false), NO_ROW, null, [NO_ROW, NO_ROW]],
  [(c) => startGivingRole(c, GIVE, true).then(Boolean), NO_ROWS, true, [NO_ROWS]],
  [(c) => finishGivingRole(c, GIVE), NO_ROW, false, [NO_ROW, NO_ROW]],
  [(c) => finishTakingRole(c, TAKE), NO_ROW, false, [NO_ROW, NO_ROW]],
  // Streamers' Discord servers: messages, panels and invites
  [(c) => listMessageSchedules(c, "guild"), NO_ROWS, []],
  [(c) => getMessageSchedule(c, "guild", ID), NO_ROW, null],
  [(c) => createMessageSchedule(c, "guild", NEW_SCHEDULE), NO_ROW, { refused: "message_gone" }, [found({ id: ID })]],
  [(c) => updateMessageSchedule(c, "guild", ID, { message_id: ID }), NO_ROW, { refused: "gone" }, [found(NEW_SCHEDULE), found({ id: ID })]],
  [(c) => claimMessageSchedules(c), NO_ROWS, []],
  [(c) => listTicketPanels(c, "guild"), NO_ROWS, []],
  [(c) => getTicketPanel(c, "guild", ID), NO_ROW, null],
  [(c) => updateTicketPanel(c, "guild", ID, {}), NO_ROW, null],
  [(c) => recordTicketPanelPost(c, "guild", ID, null), NO_ROWS, false],
  [(c) => saveTicketCategory(c, "guild", { id: ID, fields: [] }), NO_ROW, null],
  [(c) => setTicketMessages(c, "guild", { closeDm: null }), NO_ROW, undefined],
  [(c) => listOpenTicketsForSweep(c, "guild"), NO_ROWS, []],
  [(c) => claimStaleWarning(c, { id: ID, stale_warned_at: null }, new Date()), NO_ROWS, false],
  [(c) => listInviteLinks(c, "guild"), NO_ROWS, []],
  [(c) => saveInviteSnapshot(c, "guild", { invites: [], askedAt: new Date() }), NO_ROWS, undefined],
  [(c) => nameInviteLink(c, "guild", "code", null), NO_ROWS, false],
  [(c) => recordInviteJoin(c, { guildId: "guild", discordUserId: "5", code: null, joinedAt: new Date() }), NO_ROWS, true, [NO_ROWS, DUPLICATE]],
  [(c) => recordInviteCrowd(c, "guild", { joinedAt: [new Date()], links: new Map([["code", 1]]) }), found(false), false],
  [(c) => recordInviteLeave(c, "guild", "5"), NO_ROWS, false],
  [(c) => recordMissedLeaves(c, "guild", ["5"], new Date()), NO_ROWS, 0],
  [(c) => getInviteStats(c, "guild"), NO_ROWS, []],
  [(c) => findWorkflowMessage(c, { workflowId: ID, userId: ID, messageId: "1" }), NO_ROW, null],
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
