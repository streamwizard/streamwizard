/**
 * Sent into the streamer's ws-server room when a command was made, changed or
 * removed. The Twitch bot listens to it on the consumer feed and reads the
 * commands again. Without a payload: the room says whose commands.
 */
export const COMMANDS_CHANGED = "commands.changed";
