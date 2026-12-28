import { COMMANDS_CHANGED } from "@repo/commands/messages";
import { parseConsumerFrame } from "@repo/schemas/ws-server";
import { WORKFLOW_MESSAGE_TYPES, WorkflowChangedMessageSchema } from "@repo/workflows/messages";
import { type AuthHeaderProvider, ServiceSocket, type ServiceSocketOptions } from "@repo/ws-client/service-socket";
import { z } from "zod";
import { forgetCommands } from "./handle";

/** A workflow counts too: its commands go on and off with it. */
const SCHEMAS = {
  [COMMANDS_CHANGED]: z.unknown(),
  [WORKFLOW_MESSAGE_TYPES.changed]: WorkflowChangedMessageSchema,
};

/**
 * Hears from ws-server that a streamer's commands changed, so chat has the new
 * ones at once. A push that comes while this is down is lost, so every new
 * connection starts with nothing remembered.
 */
export function createCommandChangesFeed(url: string, authHeader: AuthHeaderProvider, createSocket?: ServiceSocketOptions["createSocket"]): ServiceSocket {
  return new ServiceSocket({
    url,
    query: { role: "consumer", types: Object.keys(SCHEMAS).join(",") },
    authHeader,
    name: "command-changes",
    noCredentialMessage: "no ws-server credential; a changed command takes up to a minute to reach chat",
    onOpen: () => forgetCommands(),
    onMessage: (data) => {
      const frame = parseConsumerFrame(String(data), SCHEMAS);
      if (frame.ok && frame.event) forgetCommands(frame.event.userId);
    },
    createSocket,
  });
}
