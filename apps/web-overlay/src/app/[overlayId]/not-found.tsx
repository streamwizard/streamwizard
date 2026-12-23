import type { Metadata } from "next";
import { OverlayMissing } from "@/components/overlay/overlay-missing";

export const metadata: Metadata = {
  title: "Overlay not found — StreamWizard Overlay",
  robots: { index: false, follow: false },
};

/** For a slug that isn't an overlay (any more): deleted, its link reset, or switched off. */
export default function OverlayNotFound() {
  return (
    <OverlayMissing title="This scene doesn’t exist">
      Wrong id, wrong slug, or the scene got turned off. Copy the overlay URL again from your StreamWizard dashboard and
      try that one instead.
    </OverlayMissing>
  );
}
