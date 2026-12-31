// customId namespace for the /setup wizard's components. interactionCreate
// routes anything starting with "setup:" here. Each step writes straight to
// the DB and re-renders the next step, so there's no in-memory wizard state
// to lose across bot restarts.
export const SETUP_IDS = {
  welcomeChannel: "setup:welcome-channel",
  welcomeChannelSkip: "setup:welcome-channel-skip",
  welcomeEnable: "setup:welcome-enable",
  welcomeDisable: "setup:welcome-disable",
  verifiedRole: "setup:verified-role",
  verifiedRoleSkip: "setup:verified-role-skip",
  activityEnable: "setup:activity-enable",
  activityDisable: "setup:activity-disable",
  activityIgnoredChannels: "setup:activity-ignored-channels",
  activityIgnoredSkip: "setup:activity-ignored-skip",
  ticketsYes: "setup:tickets-yes",
  ticketsNo: "setup:tickets-no",
  ticketStaffRole: "setup:ticket-staff-role",
  ticketCategory: "setup:ticket-category",
  ticketPanelChannel: "setup:ticket-panel-channel",
} as const;
