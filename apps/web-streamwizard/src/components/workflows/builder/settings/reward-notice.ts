import type { BuilderOptions } from "../builder-options";

/**
 * What the reward picker has to say about the reward a step holds: the list
 * couldn't load, or the reward isn't on the channel anymore. Null when there
 * is nothing wrong, with a reward picked or not.
 */
export function rewardNotice(rewards: BuilderOptions["rewards"], rewardId: string, oursOnly: boolean): string | null {
  if (rewards === null) {
    const failed = "Couldn't load your rewards from Twitch.";
    if (rewardId) return `${failed} The reward you picked is still set.`;
    return oursOnly ? `${failed} No reward is picked yet.` : `${failed} It runs on any reward for now.`;
  }
  const reward = rewards.find((r) => r.id === rewardId);
  if (!rewardId || (reward && (reward.ours || !oursOnly))) return null;
  if (reward) return `StreamWizard didn't make "${reward.title}", so this step can't change it. Pick another one.`;
  return oursOnly ? "This reward doesn't exist anymore. Pick another one." : "This reward doesn't exist anymore, so nothing starts this workflow. Pick another one.";
}
