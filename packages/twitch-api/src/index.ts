export type { ChannelSearchResult, TwitchUser, TwitchGame, TwitchCategory } from "./search";
export type { ClipDownloadUrl } from "./clips";
export type { Vod } from "@repo/types/helix";
export type { GetVodsParams } from "./vods";
export type { ContentLabelId, UpdateChannelParams, ChannelInformation, CustomReward, CustomRewardUpdate, NewCustomReward } from "./channels";
export type { AnnouncementColor, ChatterRef, TwitchBadgeSet, TwitchBadgeVersion, TwitchChannelEmote, SendChatMessageResponse } from "./chat";
export type { BitsLeaderboardEntry, BitsLeaderboardPeriod, TwitchCheermote, TwitchCheermoteTier } from "./bits";
export type { CreatorGoal, CreatorGoalType } from "./goals";
export type { AdSchedule } from "./ads";
export type { HelixPoll, HelixPollChoice, HelixPollStatus } from "./polls";
export type { HelixPrediction, HelixPredictionOutcome, HelixPredictionStatus } from "./predictions";
export type { AutoModCategory, ChatSettingsUpdate, HelixBan, HelixBlockedTerm, SuspiciousStatus } from "./moderation";
export type { BlockReason } from "./users";
export type { NewScheduleSegment, ScheduleSegment, UpcomingSchedule } from "./schedule";
export type { Subscription } from "./subscriptions";
export type { HypeTrainNow, HypeTrainStatus } from "./hype-train";
export type { CharityAmount, CharityCampaign } from "./charity";
export type {
  Conduit,
  ConduitShard,
  ConduitShardError,
  ConduitShardStatus,
  EventSubSubscription,
  SubscriptionsPage,
  SubscriptionsPageOptions,
  Transport,
  UpdateShardsResult,
} from "./eventsub";
export { STREAMWIZARD_BOT_USER_ID } from "./chat";
export { validateTwitchToken, type TwitchTokenValidation } from "./auth";

import { TwitchChatClient } from "./chat";
import { TwitchBitsClient } from "./bits";
import { TwitchEventSubClient } from "./eventsub";
import { TwitchFollowersClient } from "./followers";
import { TwitchSubscriptionsClient } from "./subscriptions";
import { TwitchMarkersClient } from "./markers";
import { TwitchClipsClient } from "./clips";
import { TwitchStreamsClient } from "./stream";
import { TwitchVodsClient } from "./vods";
import { TwitchSearchClient } from "./search";
import { TwitchAdsClient } from "./ads";
import { TwitchChannelsClient } from "./channels";
import { TwitchAuthClient } from "./auth";
import { TwitchGoalsClient } from "./goals";
import { TwitchPollsClient } from "./polls";
import { TwitchPredictionsClient } from "./predictions";
import { TwitchModerationClient } from "./moderation";
import { TwitchRaidsClient } from "./raids";
import { TwitchUsersClient } from "./users";
import { TwitchScheduleClient } from "./schedule";
import { TwitchHypeTrainClient } from "./hype-train";
import { TwitchCharityClient } from "./charity";

export class TwitchApi {
  public chat: TwitchChatClient;
  public bits: TwitchBitsClient;
  public eventsub: TwitchEventSubClient;
  public followers: TwitchFollowersClient;
  public subscriptions: TwitchSubscriptionsClient;
  public markers: TwitchMarkersClient;
  public clips: TwitchClipsClient;
  public streams: TwitchStreamsClient;
  public videos: TwitchVodsClient;
  public search: TwitchSearchClient;
  public ads: TwitchAdsClient;
  public channels: TwitchChannelsClient;
  public auth: TwitchAuthClient;
  public goals: TwitchGoalsClient;
  public polls: TwitchPollsClient;
  public predictions: TwitchPredictionsClient;
  public moderation: TwitchModerationClient;
  public raids: TwitchRaidsClient;
  public users: TwitchUsersClient;
  public schedule: TwitchScheduleClient;
  public hypeTrain: TwitchHypeTrainClient;
  public charity: TwitchCharityClient;

  constructor(broadcaster_id: string | null = null) {
    this.chat = new TwitchChatClient(broadcaster_id);
    this.bits = new TwitchBitsClient(broadcaster_id);
    this.eventsub = new TwitchEventSubClient(broadcaster_id);
    this.followers = new TwitchFollowersClient(broadcaster_id);
    this.subscriptions = new TwitchSubscriptionsClient(broadcaster_id);
    this.markers = new TwitchMarkersClient(broadcaster_id);
    this.clips = new TwitchClipsClient(broadcaster_id);
    this.streams = new TwitchStreamsClient(broadcaster_id);
    this.videos = new TwitchVodsClient(broadcaster_id);
    this.search = new TwitchSearchClient(broadcaster_id);
    this.ads = new TwitchAdsClient(broadcaster_id);
    this.channels = new TwitchChannelsClient(broadcaster_id);
    this.auth = new TwitchAuthClient(broadcaster_id);
    this.goals = new TwitchGoalsClient(broadcaster_id);
    this.polls = new TwitchPollsClient(broadcaster_id);
    this.predictions = new TwitchPredictionsClient(broadcaster_id);
    this.moderation = new TwitchModerationClient(broadcaster_id);
    this.raids = new TwitchRaidsClient(broadcaster_id);
    this.users = new TwitchUsersClient(broadcaster_id);
    this.schedule = new TwitchScheduleClient(broadcaster_id);
    this.hypeTrain = new TwitchHypeTrainClient(broadcaster_id);
    this.charity = new TwitchCharityClient(broadcaster_id);
  }
}
