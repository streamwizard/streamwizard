"use client";

import { Suspense, use, useState } from "react";
import { Plus } from "lucide-react";
import { Button, Skeleton } from "@repo/ui";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import type { RolesPage } from "@/lib/discord/roles/load";
import type { ChannelRewards } from "@/lib/discord/roles/rewards";
import { NewRewardRole, RewardRoleItem } from "./reward-role-item";

/** Where a streamer makes rewards on Twitch. */
const TWITCH_REWARDS_URL = "https://dashboard.twitch.tv/viewer-rewards/channel-points/rewards";

interface RewardRolesProps extends Pick<RolesPage, "rewardRoles" | "rewardUsage" | "rewards"> {
  guildId: string;
  /** The address of this page, to come back to from Twitch. */
  path: string;
  /** Whether Twitch roles is on. While it's off a redemption gives nothing. */
  enabled: boolean;
}

/** Roles that viewers get for channel points. */
export function RewardRoles({ guildId, path, enabled, rewardRoles, rewardUsage, rewards }: RewardRolesProps) {
  return (
    <section className="space-y-3">
      <UsageHeading small usage={rewardUsage} full={`You're using all ${rewardUsage.allowed}. Remove one to make room for another.`}>
        Channel point roles
      </UsageHeading>
      <div className="text-muted-foreground space-y-2 text-sm">
        <p data-record="true">
          A viewer redeems your reward on Twitch and gets the role in Discord, for as long as you say. Redeem it again, and
          the days add up.
        </p>
        <p data-record="true">
          Not connected yet? The role waits for them for 30 days. It comes by itself once they connect and are in your server.
        </p>
        {!enabled && rewardRoles.length > 0 && (
          <p className="text-foreground" data-record="true">
            Twitch roles is off, so a redemption gives no role right now.
          </p>
        )}
      </div>
      {rewardRoles.length > 0 && (
        <div className="divide-y border-y">
          {rewardRoles.map((rule) => (
            <RewardRoleItem key={rule.ruleId} guildId={guildId} rule={rule} rewards={rewards} />
          ))}
        </div>
      )}
      {!isFull(rewardUsage) && (
        <Suspense
          fallback={
            <div role="status" aria-label="Asking Twitch for your rewards">
              <Skeleton className="h-11 w-56 md:h-9" />
            </div>
          }
        >
          <AddRewardRole guildId={guildId} path={path} rewards={rewards} taken={rewardRoles.map((rule) => rule.rewardId)} />
        </Suspense>
      )}
    </section>
  );
}

interface AddRewardRoleProps {
  guildId: string;
  path: string;
  rewards: Promise<ChannelRewards>;
  /** Rewards that give a role here already. */
  taken: string[];
}

function AddRewardRole({ guildId, path, rewards, taken }: AddRewardRoleProps) {
  const answer = use(rewards);
  const [adding, setAdding] = useState(false);
  if (answer.status !== "ready") return <NoRewards status={answer.status} path={path} />;
  if (answer.rewards.length === 0) {
    return (
      <div className="text-muted-foreground space-y-3 text-sm">
        <p data-record="true">Your channel has no channel point rewards yet. Make one on Twitch, then reload this page.</p>
        <Button asChild variant="outline" size="sm" className="h-11 md:h-8">
          <a href={TWITCH_REWARDS_URL} target="_blank" rel="noreferrer">
            Open your Twitch rewards
          </a>
        </Button>
      </div>
    );
  }
  if (adding) return <NewRewardRole guildId={guildId} rewards={answer.rewards} taken={taken} onClose={() => setAdding(false)} />;
  return (
    <Button variant="outline" className="h-11 md:h-9" onClick={() => setAdding(true)}>
      <Plus aria-hidden className="h-4 w-4" /> Add a channel point role
    </Button>
  );
}

const WHY_NOT: Record<Exclude<ChannelRewards["status"], "ready">, string> = {
  not_affiliate: "Twitch gives channel points to Affiliates and Partners. Once your channel is one, you can pick a reward here.",
  needs_twitch: "Twitch doesn't let us read your channel point rewards. Connect Twitch again, and they show up here.",
  not_answering: "Twitch didn't answer, so we can't show your rewards right now. Reload the page in a minute.",
};

function NoRewards({ status, path }: { status: keyof typeof WHY_NOT; path: string }) {
  return (
    <div className="text-muted-foreground space-y-3 text-sm">
      <p data-record="true">{WHY_NOT[status]}</p>
      {status === "needs_twitch" && <TwitchConnectButton feature="base" next={path} className="h-11 md:h-8" />}
    </div>
  );
}
