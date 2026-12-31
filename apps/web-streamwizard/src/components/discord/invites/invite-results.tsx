import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Card } from "@repo/ui/components/ui/card";
import { Notice } from "@/components/discord/notice";
import { followedText, hasCrowd, inviteTitle, type InviteRow as Invite, mostJoined, stayedPercent } from "@/lib/discord/invites/overview";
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

/** More links than this that are equal are only counted. */
const MAX_NAMED = 3;
const inOneLine = new Intl.ListFormat("en-GB");

function Titles({ of }: { of: Invite[] }) {
  if (of.length > MAX_NAMED) return `${of.length} links`;
  return inOneLine.formatToParts(of.map(inviteTitle)).map(({ type, value }, index) =>
    type === "element" ? (
      <strong key={index} className="font-medium break-words">
        {value}
      </strong>
    ) : (
      value
    ),
  );
}

/** The answer the page is for: the best link, or the best ones when they are equal. */
function Answer({ best, isSure, range }: { best: [Invite, ...Invite[]]; isSure: boolean; range: InviteRange }) {
  const [first, ...equal] = best;
  const { joined, stillHere } = first;
  return (
    <p>
      <Titles of={best} /> {equal.length > 0 || first.code === null ? "bring" : "brings"} in the most people
      {!isSure && " we know the link of"}
      {equal.length > 0 ? (
        <>
          , and they are equal: {people(joined)} joined through each of them {range.inWords}.
        </>
      ) : (
        <>
          : {people(joined)} joined {range.inWords}
          {hasCrowd(first) ? (
            <>. {followedText(first)}</>
          ) : (
            <>
              , and {stillHere.toLocaleString("en-US")} {stillHere === 1 ? "is" : "are"} still here ({stayedPercent(first)}%).
            </>
          )}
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
  const { ranked, waiting, quiet, unknown, inviters, setup } = invites;
  const { best, isSure } = mostJoined(invites);
  const [first, ...others] = best;
  const winner = others.length === 0 && ranked.length > 1 && isSure ? first : null;
  const shared = { guildId, inviters, setup, isOn, most: first?.joined ?? 0 };

  return (
    <div className="space-y-4">
      {!isOn && setup.usage.used > 0 && (
        <Notice>
          <p data-record="true">
            Invite tracking is off, so the bot can&apos;t see who joins with which link. The roles and welcome texts of your links do
            nothing now. They work again once you switch it on.
          </p>
        </Notice>
      )}
      {first ? (
        <div className="space-y-1">
          <Answer best={[first, ...others]} isSure={isSure} range={range} />
          {ranked.some(hasCrowd) && (
            <p className="text-muted-foreground text-sm" data-record="true">
              When people join at the same moment, we see how many used each link but not always who did. Of those people we
              can&apos;t say who stayed.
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
            <InviteRow key={invite.code ?? "voice"} {...shared} invite={invite} best={invite === winner} />
          ))}
          {waiting.map((invite) => (
            <InviteRow key={invite.code} {...shared} invite={invite} />
          ))}
        </Rows>
      )}

      {unknown.joined > 0 && (
        <Card className="gap-1 border-dashed p-4 text-sm shadow-none">
          <h3 className="text-sm font-medium" data-record="true">
            Link unknown
          </h3>
          <p className="tabular-nums">
            {people(unknown.joined)} joined
            {hasCrowd(unknown) ? (
              <>. {followedText(unknown)}</>
            ) : (
              <>
                , {unknown.stillHere.toLocaleString("en-US")} still here ({stayedPercent(unknown)}%)
              </>
            )}
          </p>
          <p className="text-muted-foreground" data-record="true">
            Discord doesn&apos;t say which link somebody used, so we work it out from how often each one was used. When those numbers
            don&apos;t add up, for example because somebody joined without a link, we can&apos;t tell. So your links can have brought
            in more people than you see here.
          </p>
        </Card>
      )}

      {ranked.length + unknown.joined > 0 && (
        <p className="text-muted-foreground text-sm" data-record="true">
          Somebody who leaves and comes back counts again. People who joined before you switched this on, or while the bot was
          offline, aren&apos;t counted.
        </p>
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
