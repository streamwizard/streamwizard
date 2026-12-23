"use client";

import { useCallback, useState, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { useDraftReplacement } from "@/hooks/use-draft-replacement";
import { PostPresence } from "@/providers/post-presence";
import { ReplacingDialog } from "../replacing-dialog";
import { ContentEditor } from "./content-editor";

type OwnProps = "replaceDraft" | "replacing" | "beside" | "setBeside" | "focused" | "setFocused";

/**
 * An open post. The editor owns its text after it opens, and every save builds
 * on the text it opened with. So when the whole draft is replaced on the server
 * (discarding the changes, and taking that back), a new editor opens on it as
 * soon as the page has it.
 */
export function OpenEditor(props: Omit<ComponentProps<typeof ContentEditor>, OwnProps>) {
  const router = useRouter();
  // Kept here, so the preview next to the editor stays open and shows the other text.
  const [beside, setBeside] = useState(false);
  // The same for focus mode. It isn't remembered anywhere else: another post, or this one later, opens with the menus.
  const [focused, setFocused] = useState(false);
  const [key, setKey] = useState(0);
  const load = useCallback(() => router.refresh(), [router]);
  const { replacement, replace, finish } = useDraftReplacement(load);
  if (replacement && replacement.stored !== null && props.lockVersion >= replacement.stored) {
    setKey(key + 1);
    finish();
  }

  return (
    <PostPresence contentId={props.id}>
      <ContentEditor
        key={key}
        {...props}
        replaceDraft={replace}
        replacing={replacement !== null}
        beside={beside}
        setBeside={setBeside}
        focused={focused}
        setFocused={setFocused}
      />
      <ReplacingDialog replacement={replacement} />
    </PostPresence>
  );
}
