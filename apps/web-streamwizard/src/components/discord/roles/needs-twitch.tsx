import { Notice } from "@/components/discord/notice";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { TWITCH_ROLES, type TwitchRoleSlot } from "@/lib/discord/roles/twitch-roles";

const listed = new Intl.ListFormat("en-GB");

/** The roles nobody can get until the streamer lets us read who that is on Twitch. Asks for all of them in one go. */
export function NeedsTwitch({ slots, next }: { slots: readonly TwitchRoleSlot[]; next: string }) {
  if (slots.length === 0) return null;
  const who = [...new Set(slots.map((slot) => TWITCH_ROLES[slot].who))];
  const ask = [...new Set(slots.map((slot) => TWITCH_ROLES[slot].ask))];
  return (
    <Notice>
      <p data-record="true">
        Twitch only tells us who your {listed.format(who)} are with your OK, so nobody gets {who.length === 1 ? "that role" : "those roles"} yet.
        We only read it, and never change who is what on your channel.
      </p>
      <TwitchConnectButton feature={ask} next={next} className="h-11 md:h-8" />
    </Notice>
  );
}
