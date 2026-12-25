import type { BuiltMessageChannel } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";

/**
 * The channel for publishBuiltMessage(), with a nonce on every new message.
 * discord.js sends again when Discord's answer doesn't come, and a timed
 * message can be picked up again after a crash: with the same nonce Discord
 * gives back the message it already posted. `nonceOf` gets the place of the
 * message in what is sent, from 0.
 */
export function sendOnce(channel: MessageChannel, nonceOf: (index: number) => string): BuiltMessageChannel {
  let sends = 0;
  return {
    id: channel.id,
    messages: channel.messages,
    send: (payload) => channel.send({ ...payload, nonce: nonceOf(sends++), enforceNonce: true }),
  };
}
