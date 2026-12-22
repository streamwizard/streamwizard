import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { JsonLd } from "@/components/public/seo/json-ld";
import { authorDescription, authorPageSchema } from "@/lib/cms/author-page";
import { cmsImageUrl } from "@/lib/cms/images";
import { loadAuthorPage, type ListPageProps } from "@/lib/cms/list-pages";
import { postListHref, postListMetadata } from "@/lib/cms/post-list";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import { AuthorView } from "./author-view";
import { NOT_FOUND_METADATA } from "./content-detail";

// /authors/<slug>. The checks come before anything renders, so an old
// address is a real redirect (308) and one nobody has a real 404 (no
// loading.tsx here, see content-index.tsx).

export async function authorMetadata(props: ListPageProps): Promise<Metadata> {
  const found = await loadAuthorPage(props);
  if (!found) return NOT_FOUND_METADATA;
  const { author, list, path } = found;
  return postListMetadata({ title: author.name, description: authorDescription(author), path }, list, absoluteUrl);
}

export async function AuthorPage(props: ListPageProps) {
  const found = await loadAuthorPage(props);
  if (!found) notFound();
  if (found.moved) permanentRedirect(postListHref(found.path, found.list.page));
  return (
    <>
      <JsonLd schema={breadcrumbSchema(found.author.name, found.path)} />
      <JsonLd schema={authorPageSchema(found.author, { absoluteUrl, imageUrl: cmsImageUrl })} />
      <AuthorView {...found} />
    </>
  );
}
