import Link from "next/link";
import { Network, UserPlus } from "lucide-react";
import type { DiscordBotAccount } from "@repo/supabase/queries/subscriptions/discord-bot-accounts";
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/ui/avatar";
import { Badge } from "@repo/ui/components/ui/badge";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { PageHeader } from "@/components/shared/page/page-header";
import { SectionHeading } from "@/components/shared/page/section-heading";
import type { StreamerServersData } from "@/lib/discord/streamer-servers";
import type { StreamerServer } from "@/types/discord";
import { InviteButton } from "./invite-dialog";
import { InvitedAccountMenu } from "./invited-account-menu";
import { ProblemCountButton } from "./server-details-dialog";
import { ServerMenu } from "./server-menu";
import { SERVER_STATES, serverName, stateReason, stillHasBot } from "./server-state";

const NONE = <span className="text-muted-foreground/60">–</span>;

/** The first cell of both lists. DataList can wrap it in a link, so this is spans all the way down. */
function NameCell({ name, line, imageUrl }: { name: string; line: string | null; imageUrl: string | null }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <Avatar className="size-8">
        {imageUrl && <AvatarImage src={imageUrl} alt="" />}
        <AvatarFallback className="text-xs">{name.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="min-w-0">
        <span className="block truncate">{name}</span>
        {line && <span className="block truncate text-xs font-normal text-muted-foreground">{line}</span>}
      </span>
    </span>
  );
}

const accountName = (account: DiscordBotAccount) => account.twitch?.username ?? account.name ?? "Account without a name";

const inviteBadge = ({ plan }: DiscordBotAccount) =>
  plan.counts ? <Badge>Invited</Badge> : <Badge variant="outline">{plan.status === "canceled" ? "Withdrawn" : "Ended"}</Badge>;

const ACCOUNT_COLUMNS: DataColumn<DiscordBotAccount>[] = [
  {
    key: "account",
    header: "Account",
    mobile: "title",
    className: "max-w-64 @4xl:max-w-96",
    cell: (account) => <NameCell name={accountName(account)} line={account.plan.note} imageUrl={account.twitch?.profileImageUrl ?? null} />,
  },
  { key: "invite", header: "Invite", mobile: "badge", cell: inviteBadge },
  { key: "since", header: "Since", cell: ({ plan }) => <LocalTime iso={plan.createdAt} format="date" className="whitespace-nowrap" /> },
  {
    key: "until",
    header: "Until",
    cell: ({ plan }) =>
      plan.endsAt ? (
        <LocalTime iso={plan.endsAt} format="date" className="whitespace-nowrap" />
      ) : plan.counts ? (
        <span className="text-muted-foreground">No end date</span>
      ) : (
        NONE
      ),
  },
  { key: "servers", header: "Servers", headClassName: "text-right", className: "text-right tabular-nums", cell: ({ servers }) => servers },
];

function StateCell({ server }: { server: StreamerServer }) {
  const state = SERVER_STATES[server.state];
  const reason = stateReason(server);
  return (
    <div className="space-y-1">
      <Badge variant={state.variant}>{state.label}</Badge>
      {stillHasBot(server) && <p className="text-xs text-amber-700 dark:text-amber-400">The bot is still in the server</p>}
      {reason && <p className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{reason}</p>}
    </div>
  );
}

const SERVER_COLUMNS: DataColumn<StreamerServer>[] = [
  {
    key: "server",
    header: "Server",
    mobile: "title",
    className: "max-w-56 @4xl:max-w-80",
    cell: (server) => <NameCell name={serverName(server)} line={server.name && server.guildId} imageUrl={server.iconUrl} />,
  },
  {
    key: "owner",
    header: "Owner",
    className: "max-w-40 truncate",
    cell: ({ owner }) =>
      owner ? (
        <Link href={`/users/${owner.userId}`} className="hover:underline">
          {owner.name}
        </Link>
      ) : (
        NONE
      ),
  },
  { key: "state", header: "State", className: "max-w-64 whitespace-normal", cell: (server) => <StateCell server={server} /> },
  {
    key: "added",
    header: "Added",
    cell: ({ addedAt }) => (addedAt ? <LocalTime iso={addedAt} format="date" className="whitespace-nowrap" /> : NONE),
  },
  {
    key: "problems",
    header: "Problems",
    cell: (server) => {
      if (!server.botIsIn) return NONE;
      return server.problems.length > 0 ? <ProblemCountButton server={server} /> : <span className="text-muted-foreground">None</span>;
    },
  },
];

/** The Streamer servers page without its data loading, so it can be drawn with sample rows too. */
export function StreamerServersView({ accounts, servers }: StreamerServersData) {
  const invitedIds = accounts.filter(({ plan }) => plan.counts).map(({ userId }) => userId);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Streamer servers"
        description="Who may use our bot in their own Discord servers, and where it is. Our own server isn't in this list."
      >
        <InviteButton invitedIds={invitedIds} />
      </PageHeader>

      <section className="space-y-3">
        <SectionHeading>Invited accounts</SectionHeading>
        {accounts.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <UserPlus />
              </EmptyMedia>
              <EmptyTitle>Nobody is invited yet</EmptyTitle>
              <EmptyDescription>Invite a StreamWizard account, and it can add the bot to its own servers.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Card className="py-0">
            <CardContent className="px-0 sm:px-2">
              <DataList
                rows={accounts}
                rowKey={(account) => account.userId}
                rowHref={(account) => `/users/${account.userId}`}
                columns={ACCOUNT_COLUMNS}
                actions={(account) => (
                  <InvitedAccountMenu
                    userId={account.userId}
                    name={accountName(account)}
                    subscriptionId={account.plan.subscriptionId}
                    invited={account.plan.counts}
                    servers={account.servers}
                    note={account.plan.note}
                  />
                )}
              />
            </CardContent>
          </Card>
        )}
      </section>

      <section className="space-y-3">
        <SectionHeading>Servers</SectionHeading>
        {servers.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Network />
              </EmptyMedia>
              <EmptyTitle>No servers yet</EmptyTitle>
              <EmptyDescription>A server shows up here once somebody who is invited adds the bot to it.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Card className="py-0">
            <CardContent className="px-0 sm:px-2">
              <DataList
                rows={servers}
                rowKey={(server) => server.guildId}
                columns={SERVER_COLUMNS}
                actions={(server) => <ServerMenu server={server} />}
              />
            </CardContent>
          </Card>
        )}
      </section>
    </div>
  );
}
