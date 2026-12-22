import { drawShareCard } from "@/lib/cms/og";
import { loadSharing } from "@/lib/cms/preview";
import { OG_CONTENT_TYPE } from "@/lib/seo/og-image";

// The draft's share card, for the page above it. Under the same link, so it
// stops working together with it.

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const sharing = await loadSharing(token);
  if (sharing.state !== "active") return new Response(null, { status: 404 });
  const card = await drawShareCard(sharing.row);
  // next/og lets everyone keep its images for a year. This one changes with
  // every save, and nobody but the link's holder may get it.
  return new Response(card.body, {
    headers: { "Content-Type": OG_CONTENT_TYPE, "Cache-Control": "private, no-store" },
  });
}
