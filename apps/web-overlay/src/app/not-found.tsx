import type { Metadata } from "next";
import { OverlayMissing } from "@/components/overlay/overlay-missing";

export const metadata: Metadata = {
  title: "Not found — StreamWizard Overlay",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <OverlayMissing title="No overlay here">
      This link doesn’t point at a real overlay. Grab the correct URL from your StreamWizard dashboard and drop it back
      into OBS.
    </OverlayMissing>
  );
}
