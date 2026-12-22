// Event types the stream activity feed shows. No imports, so the dashboard's
// client-side live listener can use the same list as the first load.
export const ACTIVITY_FEED_EVENT_TYPES = [
  "channel.follow",
  "channel.subscribe",
  "channel.subscription.message",
  "channel.cheer",
  "channel.raid",
  "channel.channel_points_custom_reward_redemption.add",
  "channel.update",
  "stream.online",
  "stream.offline",
  "channel.ad_break.begin",
] as const;
