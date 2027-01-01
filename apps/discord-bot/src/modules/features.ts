import { ticketsFeature } from "@/lib/tickets/feature";
import { voiceFeature } from "@/lib/voice/feature";
import { analyticsFeature, leaderboardFeature, memberNumbersFeature } from "@/modules/analytics/feature";
import { birthdaysFeature } from "@/modules/birthdays/feature";
import { chatCommandsFeature } from "@/modules/chat-commands/feature";
import { clipsFeature } from "@/modules/clips/feature";
import { commandsFeature } from "@/modules/commands/feature";
import { invitesFeature } from "@/modules/invites/feature";
import { membersFeature, twitchRolesFeature } from "@/modules/members/feature";
import { messagesFeature } from "@/modules/messages/feature";
import { privacyFeature } from "@/modules/privacy/feature";
import { queueFeature } from "@/modules/queue/feature";
import { roleButtonsFeature } from "@/modules/role-buttons/feature";
import { everyServerFeature } from "@/modules/servers/every-server-feature";
import type { BotFeature } from "@/modules/servers/feature";
import { ownServerFeature } from "@/modules/servers/own-server-feature";
import { viewerLinkFeature } from "@/modules/viewer-link/feature";
import { agreeFeature, boostFeature, joinRoleFeature, leaveFeature, welcomeFeature } from "@/modules/welcome/feature";
import { workflowsFeature } from "@/modules/workflows/feature";

/** Everything the bot does, one line per feature. See BotFeature for what a feature can hook into. */
export const FEATURES: readonly BotFeature[] = [
  ownServerFeature, //
  everyServerFeature,
  privacyFeature,
  ticketsFeature,
  voiceFeature,
  messagesFeature,
  invitesFeature,
  analyticsFeature,
  memberNumbersFeature,
  leaderboardFeature,
  welcomeFeature,
  birthdaysFeature,
  joinRoleFeature,
  leaveFeature,
  boostFeature,
  agreeFeature,
  roleButtonsFeature,
  viewerLinkFeature,
  membersFeature,
  twitchRolesFeature,
  clipsFeature,
  workflowsFeature,
  chatCommandsFeature,
  queueFeature,
  commandsFeature,
];
