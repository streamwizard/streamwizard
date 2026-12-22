import type { Metadata } from "next";
import { ContentIndex, contentIndexMetadata } from "@/components/public/cms/content-index";
import type { RawSearchParams } from "@/lib/cms/filters";

interface Props {
  searchParams: Promise<RawSearchParams>;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return contentIndexMetadata("challenge", await searchParams);
}

export default async function MinecraftChallengesPage({ searchParams }: Props) {
  return <ContentIndex type="challenge" searchParams={await searchParams} />;
}
