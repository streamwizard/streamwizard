import { useEffect, useState } from "react";
import { findMediaUses } from "@/actions/media/uses";
import { inParts } from "@/hooks/media/use-media-library";
import { requestOrFail } from "@/lib/actions/guard-request";
import { mergeUses } from "@/lib/media/media-uses";
import type { MediaUse, UserAsset } from "@/types/media";

export type MediaUses = { state: "loading" } | { state: "failed" } | { state: "ready"; uses: MediaUse[] };

const failed = (error: string) => ({ data: null, error });

/** Looks up once where these files are used. */
export function useMediaUses(files: UserAsset[]): MediaUses {
  const [uses, setUses] = useState<MediaUses>({ state: "loading" });

  useEffect(() => {
    let gone = false;
    const look = async () => {
      const answers = await Promise.all(
        inParts(files.map((file) => file.id)).map((assetIds) => requestOrFail(() => findMediaUses({ assetIds }), failed)),
      );
      if (gone) return;
      const found = answers.map((answer) => answer.data);
      setUses(found.every((part) => part !== null) ? { state: "ready", uses: mergeUses(found) } : { state: "failed" });
    };
    void look();
    return () => {
      gone = true;
    };
  }, [files]);

  return uses;
}
