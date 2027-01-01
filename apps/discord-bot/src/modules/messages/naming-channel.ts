import type { BuiltMessageChannel } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";

/** The members a message is about. */
export interface Named {
  /** Their mentions as they are in the message: "<@1> and <@2>". Empty for a message about nobody. */
  line: string;
  /** Who gets a notification of it. */
  ping: readonly string[];
}

/**
 * The channel for publishBuiltMessage(), for a message about members:
 *
 * - They are pinged once, by the first message that names them. Discord
 *   notifies nobody for a name inside an embed, and shows it as a number to
 *   whoever doesn't know the member yet, so that message also gets the names
 *   on a line of its own.
 * - Every message has a nonce, so what is sent twice is posted once. `nonceOf`
 *   gets the place of the message in what is sent, from 0.
 */
export function namingChannel(channel: MessageChannel, { line, ping }: Named, nonceOf: (index: number) => string): BuiltMessageChannel {
  let named = line === "";
  let sent = 0;
  return {
    id: channel.id,
    messages: channel.messages,
    send(payload) {
      const first = !named && JSON.stringify("embeds" in payload ? payload.embeds : payload.components).includes(line);
      named ||= first;
      return channel.send({
        ...payload,
        ...(first && "embeds" in payload && { content: line }),
        allowedMentions: { parse: [], users: first ? [...ping] : [] },
        nonce: nonceOf(sent++),
        enforceNonce: true,
      });
    },
  };
}
