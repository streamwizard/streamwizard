import Link from "next/link";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { Badge, Card, CardContent } from "@repo/ui";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { loadReadyDrafts, type ReadyDraft } from "@/lib/cms/calendar/ready-drafts";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import { siteHost } from "@/lib/cms/publish/site-host";
import { reviewBadge, reviewLabel } from "@/lib/cms/review";

const COLUMNS: DataColumn<ReadyDraft>[] = [
  {
    key: "title",
    header: "Title",
    mobile: "title",
    className: "max-w-96 truncate",
    cell: (draft) => draft.title,
  },
  {
    key: "type",
    header: "Type",
    mobile: "badge",
    cell: (draft) => (
      <Badge variant="outline" className="text-xs">
        {CONTENT_TYPE_LABELS[draft.type].badge}
      </Badge>
    ),
  },
  {
    key: "checks",
    header: "Checks",
    cell: ({ warnings, review }) => (
      <span className="flex flex-wrap items-center gap-1">
        <span className="text-muted-foreground">{warnings === 0 ? "Nothing to fix" : `${warnings} worth a look`}</span>
        {review.state !== "none" && (
          <Badge variant={reviewBadge(review)} className="text-xs">
            {reviewLabel(review)}
          </Badge>
        )}
      </span>
    ),
  },
  {
    key: "edited",
    header: "Edited",
    headClassName: "text-right",
    className: "text-right text-muted-foreground",
    cell: (draft) => <LocalTime iso={draft.editedAt} format="relative" className="whitespace-nowrap tabular-nums" />,
  },
];

/** The drafts that can go live as they are and only miss a date. Reads and checks them, so it goes in a Suspense. */
export async function ReadyDrafts() {
  const ready = await loadReadyDrafts(supabaseAdmin, siteHost()).catch((error: unknown) => {
    reportError(error, "cms.calendar.ready");
    return null;
  });
  if (!ready) return <p className="text-sm text-muted-foreground">Couldn&apos;t check the drafts. Reload the page to try again.</p>;

  const { drafts, checked, unchecked } = ready;
  return (
    <>
      {drafts.length > 0 ? (
        <Card className="py-0">
          <CardContent className="px-0 sm:px-2">
            <DataList rows={drafts} rowKey={(draft) => draft.id} rowHref={(draft) => `/content/${draft.id}`} columns={COLUMNS} />
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">
          No draft is ready to go live. The Checks tab in the editor says what one still needs.{" "}
          <Link href="/content?status=draft" className="underline underline-offset-4 hover:text-foreground">
            See your drafts
          </Link>
        </p>
      )}
      {unchecked > 0 && (
        <p className="text-xs text-muted-foreground">
          Only the {checked} drafts edited last were checked. {unchecked} older {unchecked === 1 ? "one wasn't" : "ones weren't"}.
        </p>
      )}
    </>
  );
}
