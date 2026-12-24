import {
  ChannelType,
  PermissionOverwrites,
  Routes,
  type APIGuildVoiceChannel,
  type Client,
  type Guild,
  type OverwriteData,
  type REST,
  type VoiceChannel,
} from "discord.js";
import { reportError } from "@repo/sentry";
import { impatientRest } from "./rest";
import { limitWaitMs } from "./refusal";

export interface NewVoiceChannel {
  name: string;
  parentId: string | null;
  userLimit: number;
  bitrate: number;
  overwrites: OverwriteData[];
  reason: string;
}

export type MakeChannel = (guild: Guild, channel: NewVoiceChannel) => Promise<VoiceChannel>;

/** For StreamWizard's own server. */
export const makeChannel: MakeChannel = (guild, { name, parentId, userLimit, bitrate, overwrites, reason }) =>
  guild.channels.create({
    name,
    type: ChannelType.GuildVoice,
    parent: parentId,
    userLimit,
    bitrate,
    permissionOverwrites: overwrites,
    reason,
  });

/** A member doesn't wait longer than this in the lobby for Discord's limit on making channels. */
const PATIENCE_MS = 5_000;

let rest: REST | null = null;
const restOf = (client: Client): REST => (rest ??= impatientRest(client, (limit) => limitWaitMs(limit) > PATIENCE_MS));

/**
 * For a streamer's server: the same channel, but a long wait for Discord's
 * limit is an error (RateLimitError) instead of a request that hangs for
 * minutes or hours and then makes a channel nobody is waiting for.
 */
export const makeChannelOrGiveUp: MakeChannel = async (guild, { name, parentId, userLimit, bitrate, overwrites, reason }) => {
  const made = (await restOf(guild.client).post(Routes.guildChannels(guild.id), {
    body: {
      name,
      type: ChannelType.GuildVoice,
      parent_id: parentId,
      user_limit: userLimit,
      bitrate,
      permission_overwrites: overwrites.map((overwrite) => PermissionOverwrites.resolve(overwrite, guild)),
    },
    reason,
  })) as APIGuildVoiceChannel;

  try {
    const channel = await guild.channels.fetch(made.id);
    if (channel?.type !== ChannelType.GuildVoice) throw new Error("Discord made something else than a voice channel");
    return channel;
  } catch (error) {
    // Nobody knows about it yet, so nothing else would ever delete it.
    await guild.client.rest.delete(Routes.channel(made.id), { reason: "Couldn't use the temporary voice channel" }).catch((failure: unknown) =>
      reportError(failure, "discord-bot voice: delete unused channel", { guildId: guild.id, channelId: made.id }),
    );
    throw error;
  }
};
