"use client";

import { useEffect, useSyncExternalStore } from "react";
import { isPersonsBrowser } from "@/lib/overlay-client";

const NEVER_CHANGES = () => () => {};

/**
 * Stands in for an overlay that isn't there. On a stream it shows nothing, so
 * a forgotten browser source covers nothing; a person who opens the link in
 * their browser gets the reason. The server doesn't know which of the two it
 * is, so it sends the empty page.
 */
export function OverlayMissing({ title, children }: { title: string; children: string }) {
  const explain = useSyncExternalStore(NEVER_CHANGES, () => isPersonsBrowser(window), () => false);

  // OBS writes this to its own log.
  useEffect(() => {
    console.warn(`[overlay] ${title}. ${children}`);
  }, [title, children]);

  if (!explain) return null;

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        boxSizing: "border-box",
        background: "#0a0a0a",
        color: "#e5e5e5",
        fontFamily: "var(--font-geist-sans), system-ui, -apple-system, sans-serif",
        textAlign: "center",
      }}
    >
      <img src="/logo.png" alt="" width={40} height={40} style={{ opacity: 0.6, marginBottom: 20 }} />
      <p style={{ margin: 0, fontSize: 13, letterSpacing: "0.08em", opacity: 0.5 }}>404</p>
      <h1 style={{ margin: "12px 0 0", fontSize: 22, fontWeight: 600 }}>{title}</h1>
      <p style={{ margin: "16px 0 0", maxWidth: 440, fontSize: 15, lineHeight: 1.5, opacity: 0.75 }}>{children}</p>
    </div>
  );
}
