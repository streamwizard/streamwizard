import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { JsonLd } from "@/components/public/seo/json-ld";
import { categoryDescription } from "@/lib/cms/category-page";
import { collectionPageSchema } from "@/lib/cms/collection-schema";
import { loadCategoryPage, type ListPageProps } from "@/lib/cms/list-pages";
import { postListHref, postListMetadata } from "@/lib/cms/post-list";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import { CategoryView } from "./category-view";
import { NOT_FOUND_METADATA } from "./content-detail";

// /categories/<slug>. Like author-page.tsx: the checks come before anything renders.

export async function categoryMetadata(props: ListPageProps): Promise<Metadata> {
  const found = await loadCategoryPage(props);
  if (!found) return NOT_FOUND_METADATA;
  const { category, list, path } = found;
  return postListMetadata({ title: category.name, description: categoryDescription(category), path }, list, absoluteUrl);
}

export async function CategoryPage(props: ListPageProps) {
  const found = await loadCategoryPage(props);
  if (!found) notFound();
  if (found.moved) permanentRedirect(postListHref(found.path, found.list.page));
  const { category, list, path } = found;
  const page = {
    name: category.name,
    path: postListHref(path, list.page),
    description: categoryDescription(category),
    cards: list.cards,
  };
  return (
    <>
      <JsonLd schema={breadcrumbSchema(category.name, path)} />
      <JsonLd schema={collectionPageSchema(page, absoluteUrl)} />
      <CategoryView {...found} />
    </>
  );
}
