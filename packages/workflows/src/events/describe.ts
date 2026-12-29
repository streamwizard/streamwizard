import type { NeutralEvent } from "./types";

const TIER_LABEL = { "1": "Tier 1", "2": "Tier 2", "3": "Tier 3" } as const;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line on what happened, in plain words, for run history: "Raid from Alice with 12 viewers". */
export function describeEvent(event: NeutralEvent): string {
  switch (event.type) {
    case "stream.raid":
      return `Raid from ${event.data.from.name} with ${plural(event.data.viewers, "viewer", "viewers")}`;
    case "stream.follow":
      return `${event.data.user.name} followed`;
    case "stream.subscribe": {
      const { user, tier, isGift, isResub, months } = event.data;
      if (isGift) return `${user.name} got a gifted ${TIER_LABEL[tier]} sub`;
      if (isResub) return `${user.name} resubscribed for ${plural(months, "month", "months")}`;
      return `${user.name} subscribed (${TIER_LABEL[tier]})`;
    }
    case "stream.gift_sub":
      return `${event.data.gifter?.name ?? "Someone"} gifted ${plural(event.data.count, "sub", "subs")}`;
    case "stream.cheer":
      return `${event.data.user?.name ?? "Someone"} cheered ${plural(event.data.bits, "bit", "bits")}`;
    case "stream.redemption":
      return `${event.data.user.name} redeemed ${event.data.reward.title}`;
    case "stream.chat_message":
      return `${event.data.user.name} in chat: ${event.data.text.slice(0, 80)}`;
    case "stream.online":
      return event.data.category ? `You went live in ${event.data.category}` : "You went live";
    case "stream.offline":
      return "You went offline";
    case "stream.automod_hold":
      return `AutoMod held ${event.data.user.name}'s message: ${event.data.text.slice(0, 80)}`;
    case "stream.unban_request":
      return `${event.data.user.name} asked to be unbanned`;
    case "stream.hype_train_begin":
      return "A hype train started";
    case "stream.hype_train_end":
      return `The hype train ended at level ${event.data.level}`;
    case "camera.connected":
      return `${event.data.camera} connected`;
    case "camera.lost":
      return `${event.data.camera} lost its connection`;
    case "camera.back":
      return `${event.data.camera} came back after ${plural(event.data.awaySeconds, "second", "seconds")}`;
    case "camera.bitrate_low":
      return `${event.data.camera} dropped to ${event.data.kbps} kbps`;
    case "command.used": {
      const { name, command, text, platform } = event.data;
      return `${name} used !${command} ${platform === "twitch" ? "on Twitch" : "in Discord"}${text ? `: ${text.slice(0, 80)}` : ""}`;
    }
    case "discord.command_used":
      return `${event.data.member.name} used /${event.data.command}${event.data.text ? `: ${event.data.text.slice(0, 80)}` : ""}`;
    case "discord.button_clicked":
      return `${event.data.member.name} pressed the button "${event.data.button}"`;
    case "discord.member_joined":
      return `${event.data.member.name} joined ${event.data.server.name}`;
    case "discord.member_left":
      return `${event.data.member.name} left ${event.data.server.name}`;
    case "discord.rules_agreed":
      return `${event.data.member.name} agreed to the rules of ${event.data.server.name}`;
    case "discord.server_boosted":
      return `${event.data.member.name} boosted ${event.data.server.name}`;
    case "discord.role_gained":
      return `${event.data.member.name} got the role ${event.data.role.name}`;
    case "discord.role_lost":
      return `${event.data.member.name} lost the role ${event.data.role.name}`;
    case "discord.account_linked":
      return `${event.data.member.name} linked the Twitch account ${event.data.user.name}`;
    case "discord.voice_joined":
      return `${event.data.member.name} joined ${event.data.voice.name}`;
    case "discord.voice_left":
      return `${event.data.member.name} left ${event.data.voice.name}`;
    case "discord.poll_ended": {
      const { question, winner, isTie } = event.data;
      if (!winner) return `The poll "${question.slice(0, 80)}" ended${isTie ? " in a tie" : " without votes"}`;
      return `The poll "${question.slice(0, 80)}" ended: ${winner}${isTie ? " (a tie)" : ""}`;
    }
    case "queue.turn":
      return `Up from the queue: ${event.data.names}`;
    case "button.pressed":
      return `You pressed the button "${event.data.name}"`;
    case "phone.photo":
      return event.data.key ? "A photo of your stream was taken" : "No photo of your stream was taken";
    case "schedule.time":
      return `Scheduled: ${event.data.weekday} ${event.data.time}`;
  }
}
