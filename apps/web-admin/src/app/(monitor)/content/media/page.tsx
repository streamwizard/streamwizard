import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countCmsAssetsWithoutAlt, listCmsAssets, listCmsAssetUsage } from "@repo/supabase/queries/cms/assets";
import { MediaLibrary } from "@/components/content/media-library";
import { readListPage } from "@/lib/cms/list-page";
import { toMediaItem } from "@/lib/cms/media/media-items";
import { imageUses } from "@/lib/cms/media/usage";
import { cmsUploadsEnabled } from "@/lib/cms/media/storage";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 24;

type Params = { q?: string; page?: string; alt?: string };

export default async function MediaPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const search = params.q?.trim() || undefined;

  const needsAlt = params.alt === "missing";

  const [{ page, data, count, error }, withoutAlt] = await Promise.all([
    readListPage(requestedPage, PAGE_SIZE, (target) =>
      listCmsAssets(supabaseAdmin, { search, needsAlt }, target, PAGE_SIZE),
    ),
    countCmsAssetsWithoutAlt(supabaseAdmin),
  ]);
  if (error ?? withoutAlt.error) throw error ?? withoutAlt.error;
  const rows = data ?? [];
  const uses = imageUses(await listCmsAssetUsage(supabaseAdmin, rows.map((row) => row.id)));

  return (
    <MediaLibrary
      items={rows.map((row) => ({ ...toMediaItem(row), uses: uses.get(row.id) ?? [] }))}
      total={count ?? 0}
      page={page}
      pageSize={PAGE_SIZE}
      search={search}
      needsAlt={needsAlt}
      withoutAlt={withoutAlt.count ?? 0}
      uploadsEnabled={cmsUploadsEnabled()}
    />
  );
}
