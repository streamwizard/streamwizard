import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Card } from "@repo/ui/components/ui/card";
import { followedText, hasCrowd, inviteTitle, type InviteRow as Invite, stayedPercent } from "@/lib/discord/invites/overview";
import type { InviteRange } from "@/lib/discord/invites/ranges";
import type { LoadedInvites } from "@/server/discord/invites/load";
import { InviteRow } from "./invite-row";

interface InviteResultsProps {
  guildId: string;
  invites: LoadedInvites;
  range: InviteRange;
  /** Counting is on. Off: what was counted before stays on the page. */
  isOn: boolean;
}

const people = (count: number): string => (count === 1 ? "1 person" : `${count.toLocaleString("en-US")} people`);

/** The answer the page is for. `isSure`: also when everybody we know no link of came through another one. */
function Answer({ best, isSure, range }: { best: Invite; isSure: boolean; range: InviteRange }) {
  const { joined, stillHere } = best;
  return (
    <p>
      <strong className="font-medium break-words">{inviteTitle(best)}</strong> {best.code === null ? "bring" : "brings"} in the most
      people{!isSure && " we know the link of"}: {people(joined)} joined {range.inWords}
      {hasCrowd(best) ? (
        <>. {followedText(best)}</>
      ) : (
        <>
          , and {stillHere.toLocaleString("en-US")} {stillHere === 1 ? "is" : "are"} still here ({stayedPercent(best)}%).
        </>
      )}
    </p>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return (
    <Card className="gap-0 p-0">
      <ul className="divide-y">{children}</ul>
    </Card>
  );
}

/** Which links bring people in, the best one first, and under it what can't be ranked. */
export function InviteResults({ guildId, invites, range, isOn }: InviteResultsProps) {
  const { ranked, waiting, quiet, unknown, inviters } = invites;
  const [best, second] = ranked;
  const isSure = !best || unknown.joined === 0 || best.joined - (second?.joined ?? 0) > unknown.joined;
  const shared = { guildId, inviters, most: best?.joined ?? 0 };

  return (
    <div className="space-y-4">
      {best ? (
        <div className="space-y-1">
          <Answer best={best} isSure={isSure} range={range} />
          {ranked.some(hasCrowd) && (
            <p className="text-muted-foreground text-sm" data-record="true">
              When people join through different links at the same moment, Discord shows how many used each link but not who did,
              so we can&apos;t see who of them stayed.
            </p>
          )}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm" data-record="true">
          {unknown.joined > 0 ? "Nobody we could match to a link joined in this time." : "Nobody joined in this time."}
          {isOn && " Share a link for each place, and you see here which one works best."}
        </p>
      )}

      {ranked.length + waiting.length > 0 && (
        <Rows>
          {ranked.map((invite) => (
            <InviteRow key={invite.code ?? "voice"} {...shared} invite={invite} best={invite === best && ranked.length > 1 && isSure} />
          ))}
          {waiting.map((invite) => (
            <InviteRow key={invite.code} {...shared} invite={invite} />
          ))}
        </Rows>
      )}

      {unknown.joined > 0 && (
        <Card className="gap-1 border-dashed p-4 text-sm shadow-none">
          <h3 className="font-medium" data-record="true">
            Link unknown
          </h3>
          <p className="tabular-nums">
            {people(unknown.joined)} joined, {unknown.stillHere.toLocaleString("en-US")} still here ({stayedPercent(unknown)}%)
          </p>
          <p className="text-muted-foreground" data-record="true">
            Discord doesn&apos;t say which link somebody used, so we work it out from how often each one was used. When those numbers
            don&apos;t add up, for example because somebody joined without a link, we can&apos;t tell.
          </p>
        </Card>
      )}

      {quiet.length > 0 && (
        <details className="group">
          <summary className="focus-visible:ring-ring/50 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm outline-none focus-visible:ring-[3px] md:min-h-9 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="h-4 w-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
            {quiet.length === 1 ? "1 more link without a name" : `${quiet.length} more links without a name`} that brought nobody in
          </summary>
          <div className="pt-2">
            <Rows>
              {quiet.map((invite) => (
                <InviteRow key={invite.code} {...shared} invite={invite} />
              ))}
            </Rows>
          </div>
        </details>
      )}
    </div>
  );
}
