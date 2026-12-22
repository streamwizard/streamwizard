"use client";

import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { missingScopesForStep, nodesMissingScopes, scopeSetFor } from "@repo/workflows/catalog/scopes";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { validateDefinition } from "@repo/workflows/definition/validate";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import type { TryItValues } from "@repo/workflows/try-it";
import type { PreviewAction } from "@repo/workflows/try-it-preview";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { previewTryWorkflow, tryWorkflow } from "@/actions/workflows/run";
import { saveWorkflow } from "@/actions/workflows/save";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { useWorkflowRunFeed } from "@/hooks/workflows/use-workflow-run-feed";
import { coalesce } from "@/lib/workflows/coalesce";
import { followTestRun, NO_TEST_RUN, nextTestRun } from "@/lib/workflows/try-it-outcomes";
import { StepDetailsDialog } from "./step-details/step-details-dialog";
import { TryItConfirm, tryItWarningSeen } from "./try-it-confirm";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { type BuilderOptions, BuilderOptionsContext } from "./builder-options";
import { BuilderHeader } from "./builder-header";
import { type BuilderStatus, BuilderStatusContext } from "./builder-status";
import { WorkflowCanvas } from "./canvas/workflow-canvas";
import { SettingsPanel } from "./settings/settings-panel";
import { removeStepWithUndo } from "./remove-step";
import { StepsPanel } from "./steps-panel";
import { isWaitingStep } from "@repo/workflows/catalog/flow";

type WorkflowBuilderProps = {
  workflowId: string;
  name: string;
  definition: WorkflowDefinition;
  enabled: boolean;
  /** Null: a token from before scopes were recorded, which counts as having them all. */
  grantedScopes: string[] | null;
  limits: { maxSteps: number; allowedStepTypes: string[] | null };
  options: BuilderOptions;
  /** The run history, rendered on the server and shown in the side panel. */
  history: ReactNode;
};

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

/** The workflow editor: header, the locked canvas, the step picker and the settings panel. */
export function WorkflowBuilder({ workflowId, name, definition, enabled: initialEnabled, grantedScopes, limits, options, history }: WorkflowBuilderProps) {
  const router = useRouter();
  const load = useWorkflowBuilderStore((s) => s.load);
  const current = useWorkflowBuilderStore((s) => s.definition);
  const currentName = useWorkflowBuilderStore((s) => s.name);
  const dirty = useWorkflowBuilderStore((s) => s.dirty);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const markSaved = useWorkflowBuilderStore((s) => s.markSaved);
  const undo = useWorkflowBuilderStore((s) => s.undo);
  const select = useWorkflowBuilderStore((s) => s.select);
  const [enabled, setEnabled] = useState(initialEnabled);
  // The test run on the cards. A ref beside the state: a message is judged against the last one, not the last render.
  const testRun = useRef(NO_TEST_RUN);
  const [outcomes, setOutcomes] = useState<BuilderStatus["outcomes"]>(NO_TEST_RUN.outcomes);
  const [busy, startTransition] = useTransition();

  const showHistory = useWorkflowBuilderStore((s) => s.showHistory);
  const aiming = useWorkflowBuilderStore((s) => s.picker !== null);
  const setShowHistory = useWorkflowBuilderStore((s) => s.setShowHistory);
  const loadedId = useRef<string | null>(null);

  // Load once per workflow. A refresh after saving brings the same definition
  // back, and reloading it would drop the selection and the undo history.
  useEffect(() => {
    if (loadedId.current === workflowId) return;
    loadedId.current = workflowId;
    load(name, definition);
  }, [workflowId, load, name, definition]);

  const validation = useMemo(() => validateDefinition(current, limits), [current, limits]);
  const missingScopeNodes = useMemo(() => new Set(nodesMissingScopes(current, grantedScopes)), [current, grantedScopes]);
  const reconnect: TwitchScopeFeature | "base" | null = useMemo(() => {
    const missing = current.nodes.flatMap((node) => missingScopesForStep(node.type, grantedScopes));
    return missing.length > 0 ? scopeSetFor(missing) : null;
  }, [current, grantedScopes]);

  const status: BuilderStatus = useMemo(() => {
    const issuesByNode = new Map<string, string[]>();
    for (const issue of validation.issues) {
      if (issue.nodeId) issuesByNode.set(issue.nodeId, [...(issuesByNode.get(issue.nodeId) ?? []), issue.message]);
    }
    return { issuesByNode, missingScopeNodes, outcomes };
  }, [validation.issues, missingScopeNodes, outcomes]);
  const generalIssues = validation.issues.filter((issue) => !issue.nodeId);

  // The history is server-rendered: every run message (a real run on stream or
  // a Try it) refreshes it, coalesced so a burst of steps is one or two fetches.
  const refreshHistory = useMemo(() => coalesce(() => router.refresh(), 800), [router]);
  useEffect(() => () => refreshHistory.cancel(), [refreshHistory]);

  useWorkflowRunFeed(
    workflowId,
    useCallback(
      (message: WorkflowRunMessage) => {
        refreshHistory.call();
        useWorkflowBuilderStore.getState().bumpRunTick();
        // The cards and the failure toast are for the streamer's own Try it.
        if (!message.test) return;
        const isWait = (nodeId: string) =>
          isWaitingStep(useWorkflowBuilderStore.getState().definition.nodes.find((n) => n.id === nodeId)?.type ?? "");
        const next = followTestRun(testRun.current, message, isWait);
        // A late message of an older test.
        if (next === testRun.current) return;
        testRun.current = next;
        setOutcomes(next.outcomes);
        if (message.kind === "finished" && message.status === "failed") {
          toast.error(message.error ?? "The run failed. Check the red step.");
        }
      },
      [refreshHistory],
    ),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (e.key === "Escape") {
        // Back to the step list.
        select(null);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const { selectedId: id } = useWorkflowBuilderStore.getState();
        if (!id) return;
        e.preventDefault();
        removeStepWithUndo(id);
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (useWorkflowBuilderStore.getState().dirty) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [undo, select]);

  /** Saves the current edits. Returns false when the save failed (the toast says why). */
  async function save(wantEnabled: boolean): Promise<boolean> {
    // What was sent becomes the saved baseline, not what the store holds when the save returns.
    const sent = { name: currentName, definition: current };
    const { data, error } = await saveWorkflow({ workflowId, ...sent, enabled: wantEnabled });
    if (!data) {
      toast.error(error ?? "Couldn't save your workflow. Try again in a minute.");
      return false;
    }
    markSaved(sent);
    setEnabled(data.enabled);
    if (wantEnabled && !data.enabled) {
      toast.warning(data.issues[0]?.message ?? "Reconnect Twitch so every step can run, then switch it on.", {
        description: "Saved, but it stays off until that's fixed.",
      });
    }
    router.refresh();
    return true;
  }

  const onSave = () => startTransition(async () => void (await save(enabled)));

  const onToggle = (next: boolean) =>
    startTransition(async () => {
      if (dirty) {
        await save(next);
        return;
      }
      const { error } = await setWorkflowEnabled(workflowId, next);
      if (error) toast.error(error);
      else setEnabled(next);
    });

  // The first Try it of a session shows what it will really do and waits for an OK.
  const [confirming, setConfirming] = useState<{ values: TryItValues; actions: PreviewAction[] } | null>(null);

  const runTest = async (values: TryItValues) => {
    testRun.current = nextTestRun(testRun.current);
    setOutcomes(testRun.current.outcomes);
    const { error } = await tryWorkflow(workflowId, values);
    if (error) toast.error(error);
    else toast.success("Running it now. Its actions are real; chat messages are tagged [test].");
  };

  const onTry = (values: TryItValues) =>
    startTransition(async () => {
      if (dirty && !(await save(enabled))) return;
      if (tryItWarningSeen()) return await runTest(values);
      const { actions, error } = await previewTryWorkflow(workflowId, values);
      if (error) toast.error(error);
      else setConfirming({ values, actions });
    });

  return (
    <BuilderOptionsContext.Provider value={options}>
      <BuilderStatusContext.Provider value={status}>
        <div className="flex h-full w-full flex-col">
          <BuilderHeader
            stepCount={validation.stepCount}
            maxSteps={limits.maxSteps}
            enabled={enabled}
            busy={busy}
            onSave={onSave}
            onToggle={onToggle}
            onTry={onTry}
            showHistory={showHistory}
            onToggleHistory={() => setShowHistory(!showHistory)}
          />
          {(reconnect || generalIssues.length > 0) && (
            <div className="space-y-2 border-b p-3">
              {reconnect && (
                <Alert>
                  <KeyRound className="h-4 w-4" />
                  <AlertTitle data-record="true">Some steps need one more Twitch permission</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span data-record="true">The workflow can't be switched on until you reconnect Twitch.</span>
                    <TwitchConnectButton feature={reconnect} next={`/dashboard/workflows/${workflowId}`} label="Reconnect Twitch" />
                  </AlertDescription>
                </Alert>
              )}
              {generalIssues.map((issue) => (
                <p key={issue.code} className="text-sm text-red-600">
                  {issue.message}
                </p>
              ))}
            </div>
          )}
          <div className="relative flex min-h-0 flex-1">
            <div className="min-w-0 flex-1">
              <WorkflowCanvas />
            </div>
            {/* One panel on the right: a step's settings, the run history, or else the step list. */}
            {selectedId ? (
              <div className="bg-background absolute inset-0 md:static md:inset-auto">
                <SettingsPanel />
              </div>
            ) : showHistory ? (
              <aside className="bg-background absolute inset-0 overflow-y-auto p-4 md:static md:inset-auto md:w-[400px] md:border-l">
                {history}
              </aside>
            ) : (
              // On a phone the canvas keeps the screen until a "+" asks for the list.
              <div className={aiming ? "bg-background absolute inset-0 md:static md:inset-auto" : "hidden md:block"}>
                <StepsPanel />
              </div>
            )}
          </div>
        </div>
        <StepDetailsDialog workflowId={workflowId} />
        <TryItConfirm
          actions={confirming?.actions ?? null}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const values = confirming?.values;
            setConfirming(null);
            if (values) startTransition(() => runTest(values));
          }}
        />
      </BuilderStatusContext.Provider>
    </BuilderOptionsContext.Provider>
  );
}
