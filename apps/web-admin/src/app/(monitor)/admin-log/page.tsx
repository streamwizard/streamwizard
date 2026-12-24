import type { Metadata } from "next";
import Link from "next/link";
import { guidSchema } from "@repo/schemas/ids";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAdminActions } from "@repo/supabase/queries/platform/admin-actions";
import { getUserNames } from "@repo/supabase/queries/users/user";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@repo/ui/components/ui/empty";
import { AdminLogList } from "@/components/admin-log/admin-log-list";
import { PageHeader } from "@/components/shared/page/page-header";
import { PageLinks } from "@/components/shared/page/page-links";
import { pageParam } from "@/lib/page-param";

export const metadata: Metadata = { title: "Admin log" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function AdminLogPage({ searchParams }: { searchParams: Promise<{ user?: string; page?: string }> }) {
  const params = await searchParams;
  const page = pageParam(params.page);
  const userId = guidSchema.safeParse(params.user).data;
  const [{ rows, total }, names] = await Promise.all([
    listAdminActions(supabaseAdmin, { subjectUserId: userId }, page, PAGE_SIZE),
    getUserNames(supabaseAdmin, userId ? [userId] : []),
  ]);

  const href = (target: number) => {
    const next = new URLSearchParams({ ...(userId && { user: userId }), page: String(target) });
    return `/admin-log?${next}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Admin log" description="What admins did here, and for whom. Kept for a year.">
        {userId && (
          <>
            <span className="text-sm text-muted-foreground">Only about {(names.has(userId) ? (names.get(userId) ?? "an account without a name") : "a deleted account")}</span>
            <Button variant="outline" size="sm" className="h-11 md:h-8" asChild>
              <Link href="/admin-log">Show everything</Link>
            </Button>
          </>
        )}
      </PageHeader>

      {rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Nothing here</EmptyTitle>
            <EmptyDescription>{userId ? "No admin did anything for this account in the last year." : "Nothing logged on this page."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card className="py-0">
          <CardContent className="p-0">
            <AdminLogList rows={rows} />
          </CardContent>
        </Card>
      )}

      <PageLinks page={page} hasMore={page * PAGE_SIZE < total} href={href} />
    </div>
  );
}
