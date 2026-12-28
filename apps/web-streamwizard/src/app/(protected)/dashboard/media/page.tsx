import type { Metadata } from "next";
import { listAssets } from "@/actions/media/assets";
import { MediaPage } from "@/components/media/media-page";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "Media" };

export default async function Page() {
  await getSessionUser();
  const { data: listing } = await listAssets();

  return (
    <div className="mx-auto w-full max-w-7xl">
      <MediaPage initialListing={listing} />
    </div>
  );
}
