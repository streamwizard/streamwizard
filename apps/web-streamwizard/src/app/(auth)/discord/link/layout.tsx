import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ViewerFrame } from "@/components/discord/viewer-link/frame";

// For viewers who come from a message of our Discord bot. Kept out of search,
// and off PUBLIC_ROUTES: on its own the page means nothing to a visitor.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  // Discord and whoever we link to don't hear which page somebody was on. Not
  // "no-referrer": browsers then hide the origin of our own forms as well.
  referrer: "same-origin",
};

export default function ViewerLinkLayout({ children }: { children: ReactNode }) {
  return <ViewerFrame>{children}</ViewerFrame>;
}
