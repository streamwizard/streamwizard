import {
  queryWsActiveConnectionsEstimate,
  queryWsAuthFailures,
  queryWsConnectionDuration,
  queryWsConnections,
  queryWsDroppedMessages,
  queryWsMessages,
  queryWsRoomEvents,
  queryWsTopMessageTypes,
} from "@repo/metrics";
import { settled } from "@/lib/settled";

/**
 * Everything the WebSocket page shows. A series that couldn't be read is null,
 * never empty: "no auth failures" has to mean that we looked.
 */
export async function fetchWsMetrics(range: string, window: string) {
  const [connections, messages, authFailures, droppedMessages, connectionDuration, roomEvents, activeConnections, topMessageTypes] =
    await Promise.allSettled([
      queryWsConnections(range, window),
      queryWsMessages(range, window),
      queryWsAuthFailures(range, window),
      queryWsDroppedMessages(range, window),
      queryWsConnectionDuration(range, window),
      queryWsRoomEvents(range, window),
      queryWsActiveConnectionsEstimate(),
      queryWsTopMessageTypes(range),
    ]);

  return {
    connections: settled(connections, null, "ws connections"),
    messages: settled(messages, null, "ws messages"),
    authFailures: settled(authFailures, null, "ws auth failures"),
    droppedMessages: settled(droppedMessages, null, "ws dropped messages"),
    connectionDuration: settled(connectionDuration, null, "ws connection duration"),
    roomEvents: settled(roomEvents, null, "ws room events"),
    activeConnections: settled(activeConnections, null, "ws active connections"),
    topMessageTypes: settled(topMessageTypes, null, "ws top message types"),
  };
}
