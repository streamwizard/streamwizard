"use client";

import useSWR from "swr";
import { getCmsPersonAction } from "@/actions/cms/people";
import { PersonName } from "@/components/content/person-name";

/** Who wrote a comment. "An admin" until the name is in, or when it can't be loaded. */
export function CommentAuthor({ id }: { id: string }) {
  // One request per person, however many comments they wrote.
  const { data } = useSWR(["cms-person", id], () => getCmsPersonAction(id), {
    revalidateOnFocus: false,
    revalidateIfStale: false,
    shouldRetryOnError: false,
  });
  return <PersonName person={data?.person ?? { name: "An admin", avatarUrl: null }} className="text-xs text-muted-foreground" />;
}
