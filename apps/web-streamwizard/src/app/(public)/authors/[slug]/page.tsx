import type { Metadata } from "next";
import { AuthorPage, authorMetadata } from "@/components/public/cms/author-page";
import type { ListPageProps } from "@/lib/cms/list-pages";

export function generateMetadata(props: ListPageProps): Promise<Metadata> {
  return authorMetadata(props);
}

export default function Page(props: ListPageProps) {
  return <AuthorPage {...props} />;
}
