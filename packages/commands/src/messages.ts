/**
 * Sent into the streamer's ws-server room when a command was made, changed or
 * removed. The Twitch bot listens to it on the consumer feed and reads the
 * commands again. Without a payload: the room says whose commands.
 */
export const COMMANDS_CHANGED = "commands.changed";

/**
 * Sent into the streamer's room when somebody joins or leaves the viewer
 * queue, or the streamer changes it. The Queue tab reads it again.
 */
export const QUEUE_CHANGED = "streamwizard.viewer_queue";

/**
 * dashboard → engine: the streamer took the next ones from the queue, so chat
 * has to hear it. Without a payload: the engine reads who in the database.
 */
export const QUEUE_TURN = "queue.turn";
