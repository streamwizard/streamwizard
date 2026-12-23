"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { NOT_KNOWN, type OthersHere } from "@/lib/cms/presence/others-here";
import { openPresence, type Presence } from "@/lib/cms/presence/presence-channel";

// Two contexts: the editor only has to say that something was typed, and must
// not render again each time someone else comes, goes or stops typing.
const TypedContext = createContext<() => void>(() => {});
const OthersContext = createContext<OthersHere>(NOT_KNOWN);

/** Lets the other admins see that this post is open here, and knows who they are. */
export function PostPresence({ contentId, children }: { contentId: string; children: React.ReactNode }) {
  const presence = useRef<Presence>(null);
  const [others, setOthers] = useState(NOT_KNOWN);
  const typed = useCallback(() => presence.current?.typed(), []);

  useEffect(() => {
    const opened = openPresence(contentId, setOthers);
    presence.current = opened;
    return () => {
      presence.current = null;
      opened.close();
      setOthers(NOT_KNOWN);
    };
  }, [contentId]);

  return (
    <TypedContext value={typed}>
      <OthersContext value={others}>{children}</OthersContext>
    </TypedContext>
  );
}

/** Tells the other admins that someone is typing. It does nothing outside PostPresence. */
export const useTyped = () => useContext(TypedContext);

export const useOthersHere = () => useContext(OthersContext);
