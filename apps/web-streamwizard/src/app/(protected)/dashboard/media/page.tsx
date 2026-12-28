import type { Metadata } from "next";
import { listAssets } from "@/actions/media/assets";
import { MediaLibrary } from "@/components/shared/media/media-library";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "Media" };

export default async function MediaPage() {
  await getSessionUser();

  const { data: listing } = await listAssets();

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Media</h1>
        <p className="text-muted-foreground">
          Your images, sounds, and videos. Upload once, use them in any overlay, widget or Discord message.
        </p>
      </div>
      <MediaLibrary initialListing={listing} />
    </div>
  );
}
