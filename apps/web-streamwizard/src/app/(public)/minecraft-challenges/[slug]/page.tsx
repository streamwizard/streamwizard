import type { Metadata } from "next";
import { ContentDetail, contentMetadata } from "@/components/public/cms/content-detail";

type Props = { params: Promise<{ slug: string }> };

export function generateMetadata({ params }: Props): Promise<Metadata> {
  return contentMetadata("challenge", params);
}

export default function MinecraftChallengePage({ params }: Props) {
  return <ContentDetail type="challenge" params={params} />;
}
