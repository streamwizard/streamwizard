import type { Metadata } from "next";
import { CategoryPage, categoryMetadata } from "@/components/public/cms/category-page";
import type { ListPageProps } from "@/lib/cms/list-pages";

export function generateMetadata(props: ListPageProps): Promise<Metadata> {
  return categoryMetadata(props);
}

export default function Page(props: ListPageProps) {
  return <CategoryPage {...props} />;
}
