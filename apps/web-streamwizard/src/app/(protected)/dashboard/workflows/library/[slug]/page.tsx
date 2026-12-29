import { notFound, redirect } from "next/navigation";
import { sharedSlugSchema } from "@/schemas/workflows";

/** Where "Use this workflow" on the public library goes: the overview, with the library open on that workflow. */
export default async function SharedWorkflowPage({ params }: { params: Promise<{ slug: string }> }) {
  const slug = sharedSlugSchema.safeParse((await params).slug);
  if (!slug.success) notFound();
  redirect(`/dashboard/workflows?library=${slug.data}`);
}
