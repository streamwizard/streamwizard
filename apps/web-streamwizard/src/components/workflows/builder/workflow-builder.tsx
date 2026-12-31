"use client";

import { missingScopesForNode, nodesMissingScopes, scopeSetsFor } from "@repo/workflows/catalog/scopes";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { validateDefinition } from "@repo/workflows/definition/validate";
import type { WorkflowRunMessage } from "@repo/workflows/messages";
import type { TryItValues } from "@repo/workflows/try-it";
import type { PreviewAction } from "@repo/workflows/try-it-preview";
import { Alert, AlertDescription, AlertTitle, cn } from "@repo/ui";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { setWorkflowEnabled } from "@/actions/workflows/manage";
import { previewTryWorkflow, tryWorkflow } from "@/actions/workflows/run";
import { saveWorkflow } from "@/actions/workflows/save";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { UnsavedChangesDialog } from "@/components/shared/unsaved-changes-dialog";
import { useBackGuard } from "@/hooks/use-back-guard";
import { useLeavingLinkGuard } from "@/hooks/use-leaving-link-guard";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { useLiveChoices } from "@/hooks/discord/use-live-choices";
import { useWorkflowRunFeed } from "@/hooks/workflows/use-workflow-run-feed";
import { requestOrFail } from "@/lib/actions/guard-request";
import { createHistoryRefresh } from "@/lib/workflows/history-refresh";
import { followTestRun, NO_TEST_RUN, nextTestRun } from "@/lib/workflows/try-it-outcomes";
import { type SavedIssues, stepIssues, withSavedIssues } from "@/lib/workflows/step-issues";
import { tryItAsks, tryItProblem } from "@/lib/workflows/try-it-plan";
import { StepDetailsDialog } from "./step-details/step-details-dialog";
import { unsavedCommands } from "@/lib/workflows/command-edits";
import { TestConfirm } from "../test-confirm";
import { LostStepsDialog } from "./lost-steps-dialog";
import { OwnWorkflowDialog } from "./own-workflow-dialog";
import { ChangedElsewhereDialog } from "./changed-elsewhere-dialog";
import { listOverCanvas, useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { type BuilderOptions, BuilderOptionsContext } from "./builder-options";
import { BuilderHeader } from "./builder-header";
import { builderShortcut, hasOpenLayer, keyFocus } from "./builder-shortcuts";
import { type BuilderStatus, BuilderStatusContext } from "./builder-status";
import { WorkflowCanvas } from "./canvas/workflow-canvas";
import { SettingsPanel } from "./settings/settings-panel";
import { removeStepWithUndo } from "./remove-step";
import { saveCommands } from "./save-commands";
import { StepsPanel } from "./steps-panel";
import { isWaitingStep } from "@repo/workflows/catalog/flow";

type WorkflowBuilderProps = {
  workflowId: string;
  name: string;
  definition: WorkflowDefinition;
  enabled: boolean;
  /** The saved version `definition` is; null before the first save. */
  version: number | null;
  /** Null: a token from before scopes were recorded, which counts as having them all. */
  grantedScopes: string[] | null;
  limits: { maxSteps: number; allowedStepTypes: string[] | null; products: string[] };
  options: BuilderOptions;
  /** The run history, rendered on the server and shown in the side panel. */
  history: ReactNode;
};

/** The right panel: beside the canvas on a wide screen, over its right side on a tablet, over all of it on a phone. */
const PANEL = "bg-background absolute inset-0 z-20 md:left-auto md:shadow-xl lg:static lg:inset-auto lg:z-auto lg:shadow-none";

/** The workflow editor: header, the locked canvas, the step picker and the settings panel. */
export function WorkflowBuilder({ workflowId, name, definition, enabled: initialEnabled, version: initialVersion, grantedScopes, limits, options, history }: WorkflowBuilderProps) {
  const router = useRouter();
  const discord = useLiveChoices(options.discord);
  const liveOptions = useMemo(() => ({ ...options, discord }), [options, discord]);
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
  const [busy, startTransition] = useActionTransition();

  const showHistory = useWorkflowBuilderStore((s) => s.showHistory);
  const listOpen = useWorkflowBuilderStore(listOverCanvas);
  const setShowHistory = useWorkflowBuilderStore((s) => s.setShowHistory);
  const loadedId = useRef<string | null>(null);
  // The version these edits were made on: a save on top of a newer one asks first.
  const version = useRef(initialVersion);

  // Load once per workflow. A refresh after saving brings the same definition
  // back, and reloading it would drop the selection and the undo history.
  // `loadNewer` empties `loadedId`, so the refresh after it does load.
  useEffect(() => {
    if (loadedId.current === workflowId) return;
    loadedId.current = workflowId;
    version.current = initialVersion;
    setEnabled(initialEnabled);
    load(name, definition);
  }, [workflowId, load, name, definition, initialVersion, initialEnabled]);

  // Closing the tab, every link in the app and the browser's Back ask first while there are unsaved edits.
  const hasUnsavedCommands = useWorkflowBuilderStore((s) => unsavedCommands(s).length > 0);
  const isUnsaved = dirty || hasUnsavedCommands;
  const { requestLeave, dialogProps: unsavedDialogProps } = useUnsavedChangesGuard(isUnsaved);
  useLeavingLinkGuard(isUnsaved, requestLeave);
  useBackGuard(isUnsaved, requestLeave);

  const validation = useMemo(() => validateDefinition(current, { ...limits, refuseUnreadValues: true }), [current, limits]);
  const missingScopeNodes = useMemo(() => new Set(nodesMissingScopes(current, grantedScopes)), [current, grantedScopes]);
  // Every permission the steps still need, for one trip to Twitch.
  const reconnect = useMemo(
    () => scopeSetsFor(current.nodes.flatMap((node) => missingScopesForNode(node, grantedScopes))),
    [current, grantedScopes],
  );

  const [savedIssues, setSavedIssues] = useState<SavedIssues | null>(null);
  const status: BuilderStatus = useMemo(
    () => ({ enabled, issuesByNode: stepIssues(withSavedIssues(validation.issues, savedIssues, current)), missingScopeNodes, outcomes }),
    [enabled, validation.issues, savedIssues, current, missingScopeNodes, outcomes],
  );
  const generalIssues = validation.issues.filter((issue) => !issue.nodeId);

  // The history is server-rendered: while it's on screen every run message (a
  // real run on stream or a Try it) refreshes it.
  const historyOpen = showHistory && selectedId === null;
  const refreshHistory = useMemo(() => createHistoryRefresh(() => router.refresh(), 800), [router]);
  useEffect(() => {
    refreshHistory.setOpen(historyOpen);
    return () => refreshHistory.setOpen(false);
  }, [refreshHistory, historyOpen]);

  useWorkflowRunFeed(
    workflowId,
    useCallback(
      (message: WorkflowRunMessage) => {
        refreshHistory.onRunMessage();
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
      const shortcut = builderShortcut(e, keyFocus(e.target), hasOpenLayer());
      if (shortcut === "undo") {
        e.preventDefault();
        undo();
      } else if (shortcut === "deselect") {
        // Back to the step list.
        select(null);
      } else if (shortcut === "remove") {
        const { selectedId: id } = useWorkflowBuilderStore.getState();
        if (!id) return;
        e.preventDefault();
        removeStepWithUndo(id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, select]);

  // Set while the streamer picks what to do with a workflow another tab saved: the save that was refused.
  const [changedElsewhere, setChangedElsewhere] = useState<{ wantEnabled: boolean | null } | null>(null);

  /**
   * Saves the current edits; `wantEnabled` null leaves On/Off as it is. Returns
   * false when that failed (the toast or the dialog says why) or a step is unfinished.
   */
  async function save(wantEnabled: boolean | null, overNewer = false): Promise<boolean> {
    // Only its commands changed: that is no new version of the workflow.
    if (!dirty && wantEnabled === null && options.startedBy.isSaved) return saveCommands();
    // What was sent becomes the saved baseline, not what the store holds when the save returns.
    const sent = { name: currentName, definition: current };
    const { data, error, changedElsewhere: changed } = await requestOrFail(
      () => saveWorkflow({ workflowId, ...sent, enabled: wantEnabled, expectedVersion: overNewer ? null : version.current }),
      (error): Awaited<ReturnType<typeof saveWorkflow>> => ({ data: null, error }),
      "Couldn't save: StreamWizard didn't answer. Your edits are still here, so check your connection and save again.",
    );
    if (changed) {
      setChangedElsewhere({ wantEnabled });
      return false;
    }
    if (!data) {
      toast.error(error ?? "Couldn't save your workflow. Try again in a minute.");
      return false;
    }
    markSaved(sent);
    version.current = data.version;
    setEnabled(data.enabled);
    setSavedIssues({ issues: [...data.issues, ...data.issuesWhileOn], definition: sent.definition });
    if ((wantEnabled ?? enabled) && !data.enabled && data.blocked !== null) {
      toast.warning(data.blocked, { description: "Saved, but it stays off until that's fixed." });
    }
    if (data.becameOwn !== null) toast.info(data.becameOwn);
    // After the workflow: a command only starts one that is saved with the trigger for it.
    const commandsSaved = await saveCommands();
    router.refresh();
    return commandsSaved && data.issues.length === 0;
  }

  const onSave = () => startTransition(async () => void (await save(null)));

  const loadNewer = () => {
    setChangedElsewhere(null);
    loadedId.current = null;
    startTransition(async () => router.refresh());
  };

  const saveMine = () => {
    const refused = changedElsewhere;
    setChangedElsewhere(null);
    if (refused) startTransition(async () => void (await save(refused.wantEnabled, true)));
  };

  const onToggle = (next: boolean) =>
    startTransition(async () => {
      // Switching on needs the edits saved. Switching off never does: it works with a half-finished step too.
      if (isUnsaved && next) {
        await save(true);
        return;
      }
      const { error } = await requestOrFail(
        () => setWorkflowEnabled(workflowId, next),
        (error) => ({ success: false, error }),
        `Couldn't switch it ${next ? "on" : "off"}: StreamWizard didn't answer. Check your connection and try again.`,
      );
      if (error) toast.error(error);
      else setEnabled(next);
    });

  // Before a Try it that saves edits or does something to a viewer or the
  // channel, the streamer sees what it will really do and says OK.
  const [confirming, setConfirming] = useState<{ values: TryItValues; actions: PreviewAction[]; savesFirst: boolean } | null>(null);

  const runTest = async (values: TryItValues) => {
    testRun.current = nextTestRun(testRun.current);
    setOutcomes(testRun.current.outcomes);
    const { error } = await requestOrFail(
      () => tryWorkflow(workflowId, values),
      (error) => ({ success: false, error }),
      "StreamWizard didn't answer. Look in the History before you try again: it may have run.",
    );
    if (error) toast.error(error);
    else toast.success("Running it now. Its actions are real; messages are tagged [test].");
  };

  const onTry = (values: TryItValues) => {
    const problem = tryItProblem({ dirty, enabled, issues: validation.issues, needsReconnect: reconnect.length > 0 });
    if (problem) {
      toast.error(problem, { description: "Fix that first, then try it. Nothing was saved or run." });
      return;
    }
    startTransition(async () => {
      const { actions, error } = await requestOrFail(
        () => previewTryWorkflow(workflowId, values, dirty ? current : undefined),
        (error) => ({ actions: [], error }),
        "StreamWizard didn't answer, so nothing was saved or run. Check your connection and try again.",
      );
      if (error) toast.error(error);
      else if (tryItAsks(dirty, actions)) setConfirming({ values, actions, savesFirst: dirty });
      else await runTest(values);
    });
  };

  const onConfirmTry = () => {
    setConfirming(null);
    if (!confirming) return;
    startTransition(async () => {
      if (confirming.savesFirst && !(await save(null))) return;
      await runTest(confirming.values);
    });
  };

  return (
    <BuilderOptionsContext.Provider value={liveOptions}>
      <BuilderStatusContext.Provider value={status}>
        <div className="flex h-full w-full flex-col">
          <BuilderHeader
            stepCount={validation.stepCount}
            maxSteps={limits.maxSteps}
            enabled={enabled}
            busy={busy}
            isUnsaved={isUnsaved}
            onSave={onSave}
            onToggle={onToggle}
            onTry={onTry}
            showHistory={showHistory}
            onToggleHistory={() => setShowHistory(!showHistory)}
          />
          {(reconnect.length > 0 || generalIssues.length > 0) && (
            <div className="space-y-2 border-b p-3">
              {reconnect.length > 0 && (
                <Alert>
                  <KeyRound className="h-4 w-4" />
                  <AlertTitle data-record="true">{reconnect.length === 1 ? "Some steps need one more Twitch permission" : "Some steps need more Twitch permissions"}</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span data-record="true">
                      The workflow can&apos;t be switched on until you reconnect Twitch.{reconnect.length > 1 && " One time covers them all."}
                    </span>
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
              <div className={PANEL}>
                <SettingsPanel />
              </div>
            ) : showHistory ? (
              <aside className={cn(PANEL, "overflow-y-auto p-4 md:w-[400px] md:border-l")}>
                {history}
              </aside>
            ) : (
              // On a phone or tablet the canvas keeps the screen until a "+" asks for the list.
              <div className={listOpen ? PANEL : "hidden lg:block"}>
                <StepsPanel />
              </div>
            )}
          </div>
        </div>
        <StepDetailsDialog workflowId={workflowId} />
        <UnsavedChangesDialog {...unsavedDialogProps} />
        <ChangedElsewhereDialog open={changedElsewhere !== null} onCancel={() => setChangedElsewhere(null)} onLoadNewer={loadNewer} onSaveMine={saveMine} />
        <LostStepsDialog />
        <OwnWorkflowDialog />
        <TestConfirm
          actions={confirming?.actions ?? null}
          savesFirst={confirming?.savesFirst ? { live: enabled } : false}
          onCancel={() => setConfirming(null)}
          onConfirm={onConfirmTry}
        />
      </BuilderStatusContext.Provider>
    </BuilderOptionsContext.Provider>
  );
}
