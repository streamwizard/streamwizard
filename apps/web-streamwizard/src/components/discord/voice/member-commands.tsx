import { Card } from "@repo/ui/components/ui/card";

const CAN_DO = [
  ["Lock it or hide it", "/voice-lock, /voice-hide"],
  ["Rename it", "/voice-rename"],
  ["Set how many people fit in", "/voice-limit"],
  ["Invite somebody", "/voice-invite"],
  ["Kick or ban somebody from it", "/voice-kick, /voice-ban"],
  ["Hand it to somebody else", "/voice-transfer"],
] as const;

/** What a member can do with the channel they got. */
export function MemberCommands() {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">What members can do with their channel</h2>
        <p className="text-muted-foreground text-sm">Whoever joined the lobby owns the channel. It goes away when the last person leaves.</p>
      </div>
      <Card className="gap-0 divide-y py-0">
        {CAN_DO.map(([what, command]) => (
          <div key={what} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5 text-sm">
            <span>{what}</span>
            <code className="text-muted-foreground text-xs">{command}</code>
          </div>
        ))}
      </Card>
    </section>
  );
}
