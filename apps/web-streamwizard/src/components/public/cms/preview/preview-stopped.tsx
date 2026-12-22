import { editorOriginFor } from "@/lib/cms/admin-origin";
import { PreviewBridge } from "./preview-bridge";

/** For a link that ran out or was turned off. */
export function PreviewStopped({ state, purpose }: { state: "expired" | "revoked"; purpose: string }) {
  const editorOrigin = editorOriginFor(purpose);
  return (
    <div className="mx-auto max-w-xl px-4 py-24 text-center">
      <h1 className="text-2xl font-semibold">This preview link stopped working</h1>
      <p className="mt-3 text-muted-foreground">
        {state === "expired" ? "It expired." : "It was turned off."} Ask whoever sent it for a new one.
      </p>
      {editorOrigin && <PreviewBridge editorOrigin={editorOrigin} shows={{ page: "stopped" }} />}
    </div>
  );
}
