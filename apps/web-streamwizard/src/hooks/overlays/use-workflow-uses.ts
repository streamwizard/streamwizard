import { useEffect } from "react";
import { getWorkflowUses } from "@/actions/overlays/workflow-uses";
import { useOverlayStore } from "@/stores/overlay-editor-store";

/**
 * Keeps the editor's store told which elements workflows use, so deleting one
 * can ask first. Checked again when the streamer comes back to this tab: they
 * may have changed a workflow in another one.
 */
export function useWorkflowUses(sceneId: string): void {
  const setWorkflowUses = useOverlayStore((s) => s.setWorkflowUses);

  useEffect(() => {
    let current = true;
    async function load() {
      const { data } = await getWorkflowUses(sceneId).catch(() => ({ data: null }));
      // Without an answer the editor keeps what it knew: deleting still works.
      if (current && data) setWorkflowUses(data);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", onVisible);
      setWorkflowUses([]);
    };
  }, [sceneId, setWorkflowUses]);
}
