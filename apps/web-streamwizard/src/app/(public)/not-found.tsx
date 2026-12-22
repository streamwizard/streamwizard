import type { Metadata } from "next";
import { NotFoundContent } from "@/components/public/not-found/not-found-content";

// For notFound() thrown by a page inside (public), such as a blog post that
// isn't live. Without this file Next used app/not-found.tsx, which brings its
// own header and footer, inside this group's layout: two of each.
// The metadata reaches the head when the 404 comes before anything streams.
// `robots: null` for the same reason as in app/not-found.tsx.
export const metadata: Metadata = { title: "Page not found", robots: null };

export default function PublicNotFound() {
  return <NotFoundContent />;
}
