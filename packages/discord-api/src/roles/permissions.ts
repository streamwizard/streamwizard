/** One permission's place in the bit set. No `1n` here: some apps compile to a target that doesn't know it. */
const bit = (position: number): bigint => BigInt(1) << BigInt(position);

/** Discord's permissions, under the names discord.js uses too. */
export const DiscordPermission = {
  CreateInstantInvite: bit(0),
  KickMembers: bit(1),
  BanMembers: bit(2),
  Administrator: bit(3),
  ManageChannels: bit(4),
  /** "Manage Server" in Discord itself. */
  ManageGuild: bit(5),
  AddReactions: bit(6),
  ViewAuditLog: bit(7),
  PrioritySpeaker: bit(8),
  Stream: bit(9),
  ViewChannel: bit(10),
  SendMessages: bit(11),
  SendTTSMessages: bit(12),
  ManageMessages: bit(13),
  EmbedLinks: bit(14),
  AttachFiles: bit(15),
  ReadMessageHistory: bit(16),
  MentionEveryone: bit(17),
  UseExternalEmojis: bit(18),
  ViewGuildInsights: bit(19),
  Connect: bit(20),
  Speak: bit(21),
  MuteMembers: bit(22),
  DeafenMembers: bit(23),
  MoveMembers: bit(24),
  UseVAD: bit(25),
  ChangeNickname: bit(26),
  ManageNicknames: bit(27),
  ManageRoles: bit(28),
  ManageWebhooks: bit(29),
  ManageGuildExpressions: bit(30),
  UseApplicationCommands: bit(31),
  RequestToSpeak: bit(32),
  ManageEvents: bit(33),
  ManageThreads: bit(34),
  CreatePublicThreads: bit(35),
  CreatePrivateThreads: bit(36),
  UseExternalStickers: bit(37),
  SendMessagesInThreads: bit(38),
  UseEmbeddedActivities: bit(39),
  /** "Timeout Members" in Discord itself. */
  ModerateMembers: bit(40),
  ViewCreatorMonetizationAnalytics: bit(41),
  UseSoundboard: bit(42),
  CreateGuildExpressions: bit(43),
  CreateEvents: bit(44),
  UseExternalSounds: bit(45),
  SendVoiceMessages: bit(46),
  SetVoiceChannelStatus: bit(48),
  SendPolls: bit(49),
  UseExternalApps: bit(50),
  PinMessages: bit(51),
  BypassSlowmode: bit(52),
} as const;

/** A bit set as REST gives it (a decimal string) or as discord.js does (`permissions.bitfield`). */
export type DiscordPermissionBits = string | bigint;

/** Several permissions as one bit set. */
export const combinePermissions = (permissions: Iterable<DiscordPermissionBits>): bigint => {
  let bits = BigInt(0);
  for (const permission of permissions) bits |= BigInt(permission);
  return bits;
};

/** Whether the bit set holds all of `needed`. Administrator holds everything. */
export function hasPermission(permissions: DiscordPermissionBits, needed: bigint): boolean {
  const bits = BigInt(permissions);
  return (bits & DiscordPermission.Administrator) !== BigInt(0) || (bits & needed) === needed;
}
