import { useRef, useState } from "react";
import { toast } from "sonner";
import { addContentCommentAction } from "@/actions/cms/comments";
import { guardRequest } from "@/lib/actions/guard-request";
import type { CommentSubject } from "./comment-composer";

/** What makes two attempts the same comment. */
const attemptKey = (body: string, parentId: string | null, { quote, anchor }: CommentSubject) =>
  JSON.stringify([body.trim(), parentId, anchor, quote]);

/** Sends comments, each under an id that stays the same until it's in: trying again never posts it twice. */
export function useSendComment(contentId: string) {
  const attempts = useRef(new Map<string, string>());
  // The ones that failed, by the same key.
  const [failed, setFailed] = useState<string[]>([]);

  /** True when it's in. */
  const send = async (body: string, parentId: string | null, about: CommentSubject): Promise<boolean> => {
    const { quote, anchor } = about;
    const key = attemptKey(body, parentId, about);
    const id = attempts.current.get(key) ?? crypto.randomUUID();
    attempts.current.set(key, id);
    const result = await guardRequest(() => addContentCommentAction({ id, contentId, body, parentId, anchor, quote }));
    if (!result || result.error) {
      if (result?.error) toast.error(result.error);
      setFailed((current) => [...current, key]);
      return false;
    }
    attempts.current.delete(key);
    setFailed((current) => current.filter((one) => one !== key));
    return true;
  };
  const hasFailed = (body: string, parentId: string | null, about: CommentSubject) =>
    failed.includes(attemptKey(body, parentId, about));

  return { send, hasFailed };
}
