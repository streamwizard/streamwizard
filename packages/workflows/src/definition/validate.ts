import { fitsTrigger, getStep, productsFor, triggerNeeded } from "../catalog/registry";
import { type FieldInput, STEP_PRODUCTS, type StepDef, type TriggerDef, visibleFields } from "../catalog/types";
import { conditionFields, conditionLeaves, type Condition, isFinishedCheck } from "../conditions/evaluate";
import { onlyValuePath, templatePaths, unreadValueProblem } from "../variables/resolve";
import { discordProblems } from "./discord-checks";
import { isStatePath } from "../variables/state-paths";
import { branchesOf, isBranching, isCountedStep } from "./graph";
import { type WorkflowDefinition, WorkflowDefinitionSchema } from "./schema";
import { settingProblems } from "./setting-problems";
import { listVariables, startingPerson, variablesBefore } from "./variables";

/**
 * Save-time checks. The dashboard runs them for the red dots on the canvas,
 * the save action runs them as the authority, and the engine trusts what was
 * saved. Messages are shown to the streamer, so they are plain words.
 */

export type ValidationIssueCode =
  | "foreign_media"
  | "invalid_shape"
  | "duplicate_node"
  | "unknown_step"
  | "step_not_allowed"
  | "wrong_trigger"
  | "invalid_config"
  | "unfinished_check"
  | "nobody"
  | "trigger_count"
  | "bad_edge"
  | "missing_branch"
  | "unreachable"
  | "cycle"
  | "too_many_steps"
  | "unknown_variable"
  | "wrong_value";

/** `field`: the setting it is about, so the panel shows it even when it wouldn't otherwise. */
export type ValidationIssue = { code: ValidationIssueCode; message: string; nodeId?: string; field?: string };

export type ValidationLimits = {
  maxSteps: number;
  /** Null or undefined: every step type is allowed. */
  allowedStepTypes?: readonly string[] | null;
  /**
   * The products the owner has ("cloud_obs"). Unset: not checked (the engine's
   * check of a whole version; it skips just the step instead).
   */
  products?: readonly string[];
  /**
   * Where every picture, sound and video must live: the owner's own media folder on the CDN
   * ("https://cdn…/assets/<userId>/"). Unset: they aren't checked (the
   * builder's own checks, which have no CDN address).
   */
  mediaPrefix?: string;
  /**
   * Also refuse a value that can't be read, like a fallback without quotes. For
   * a save: a workflow that already runs with one keeps running.
   */
  refuseUnreadValues?: boolean;
};

export type ValidatedTrigger = { nodeId: string; type: string; event: TriggerDef["event"]; config: Record<string, unknown> };

export type ValidationResult = {
  ok: boolean;
  issues: ValidationIssue[];
  /** The parsed definition with each node's config parsed (defaults applied). Null when the shape is invalid. */
  definition: WorkflowDefinition | null;
  trigger: ValidatedTrigger | null;
  stepCount: number;
};

function textsDeep(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsDeep);
  if (value && typeof value === "object") return Object.values(value).flatMap(textsDeep);
  return [];
}

/** Pictures a Discord embed holds, beside its texts. */
const EMBED_PICTURE_KEYS = ["authorIconUrl", "thumbnailUrl", "imageUrl"] as const;

/** The inputs that hold a file from the streamer's media library. */
const MEDIA_INPUTS: ReadonlySet<string> = new Set(["image", "sound", "video"]);

/** Every media link a step's settings hold: picture, sound and video fields and the pictures in a Discord embed. Empty ones don't count. */
function mediaLinks(step: StepDef, config: Record<string, unknown>): string[] {
  const links: string[] = [];
  for (const field of step.fields) {
    const value = config[field.key];
    if (MEDIA_INPUTS.has(field.input) && typeof value === "string") links.push(value);
    if (field.input === "discord_embed" && value && typeof value === "object") {
      for (const key of EMBED_PICTURE_KEYS) {
        const url = (value as Record<string, unknown>)[key];
        if (typeof url === "string") links.push(url);
      }
    }
  }
  return links.filter((url) => url !== "");
}

/** The inputs whose text can hold values (@), besides the ones that hold a value inside something bigger. */
const VALUE_INPUTS: ReadonlySet<FieldInput> = new Set(["template", "user", "discord_user", "discord_channel", "discord_message", "discord_poll", "discord_ping"]);

/** The texts in a setting that can hold values. */
function textsIn(input: FieldInput, value: unknown): string[] {
  if (VALUE_INPUTS.has(input) && typeof value === "string") return [value];
  // Every text in an embed and on a button is a template.
  return input === "discord_embed" || input === "discord_buttons" ? textsDeep(value) : [];
}

/** Every condition a step's settings hold: "Only if", each path of "Choose a path", and a trigger's own filter (not a panel field). */
function conditionsIn(step: StepDef, config: Record<string, unknown>): Condition[] {
  const conditions: Condition[] = [];
  for (const field of visibleFields(step, config)) {
    const value = config[field.key];
    if (field.input === "condition" && value) conditions.push(value as Condition);
    if (field.input === "paths" && Array.isArray(value)) {
      for (const path of value as { when?: Condition }[]) if (path.when) conditions.push(path.when);
    }
  }
  if (step.kind === "trigger" && config.filter) conditions.push(config.filter as Condition);
  return conditions;
}

/** The values a step's settings use. `own`: in a setting that can use the step's own values too. */
export function variablesUsed(step: StepDef, config: Record<string, unknown>): { path: string; own: boolean }[] {
  const used = conditionsIn(step, config)
    .flatMap(conditionFields)
    .map((path) => ({ path, own: false }));
  // What a hidden setting still holds from before does nothing, and the streamer couldn't find it to change it.
  for (const field of visibleFields(step, config)) {
    const paths = textsIn(field.input, config[field.key]).flatMap(templatePaths);
    used.push(...paths.map((path) => ({ path, own: field.ownValues === true })));
  }
  return used;
}

function hasCycle(def: WorkflowDefinition): boolean {
  const out = new Map<string, string[]>();
  for (const edge of def.edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge.to]);
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): boolean => {
    if (state.get(id) === "visiting") return true;
    if (state.get(id) === "done") return false;
    state.set(id, "visiting");
    for (const to of out.get(id) ?? []) if (visit(to)) return true;
    state.set(id, "done");
    return false;
  };
  return def.nodes.some((node) => visit(node.id));
}

function reachable(def: WorkflowDefinition, startId: string): Set<string> {
  const seen = new Set([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const edge of def.edges) {
      if (edge.from === id && !seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return seen;
}

export function validateDefinition(raw: unknown, limits: ValidationLimits): ValidationResult {
  const issues: ValidationIssue[] = [];
  const parsed = WorkflowDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: [{ code: "invalid_shape", message: "This workflow couldn't be read. Reload the page and try again." }],
      definition: null,
      trigger: null,
      stepCount: 0,
    };
  }
  const def = parsed.data;
  const steps = new Map<string, StepDef>();
  /** The steps whose settings passed their own schema. */
  const sound = new Set<string>();
  const ids = new Set<string>();
  const allowed = limits.allowedStepTypes ? new Set(limits.allowedStepTypes) : null;

  const nodes = def.nodes.map((node) => {
    if (ids.has(node.id)) issues.push({ code: "duplicate_node", message: "Two steps share the same id.", nodeId: node.id });
    ids.add(node.id);
    const step = getStep(node.type);
    if (!step) {
      issues.push({ code: "unknown_step", message: "This step doesn't exist anymore. Remove it.", nodeId: node.id });
      return node;
    }
    steps.set(node.id, step);
    if (allowed && !allowed.has(node.type)) {
      issues.push({ code: "step_not_allowed", message: `"${step.label}" isn't part of your plan.`, nodeId: node.id });
    }
    const product = limits.products && productsFor(step, node.config).find((needed) => !limits.products?.includes(needed));
    if (product) {
      issues.push({ code: "step_not_allowed", message: `"${step.label}": This step comes with ${STEP_PRODUCTS[product]}.`, nodeId: node.id });
    }
    const config = step.config.safeParse(node.config);
    if (!config.success) {
      for (const problem of settingProblems(step, node.config, config.error)) {
        issues.push({ code: "invalid_config", nodeId: node.id, ...problem, message: `"${step.label}": ${problem.message}` });
      }
      return node;
    }
    sound.add(node.id);
    return { ...node, config: config.data as Record<string, unknown> };
  });
  const definition: WorkflowDefinition = { ...def, nodes };

  const triggers = nodes.filter((node) => steps.get(node.id)?.kind === "trigger");
  if (triggers.length !== 1) {
    issues.push({
      code: "trigger_count",
      message: triggers.length === 0 ? "Pick what starts this workflow." : "A workflow can only have one starting event.",
    });
  }
  const triggerNode = triggers.length === 1 ? (triggers[0] ?? null) : null;

  const seenEdges = new Set<string>();
  for (const edge of def.edges) {
    const from = nodes.find((n) => n.id === edge.from);
    const to = nodes.find((n) => n.id === edge.to);
    if (!from || !to) {
      issues.push({ code: "bad_edge", message: "A connection points to a step that doesn't exist.", nodeId: edge.from });
      continue;
    }
    if (steps.get(to.id)?.kind === "trigger") {
      issues.push({ code: "bad_edge", message: "Nothing can lead back to the start.", nodeId: from.id });
    }
    if (!branchesOf(from).some((branch) => branch.kind === edge.kind)) {
      issues.push({ code: "bad_edge", message: "This step has a connection it can't have.", nodeId: from.id });
    }
    const key = `${edge.from}|${edge.kind}`;
    if (seenEdges.has(key)) issues.push({ code: "bad_edge", message: "This step leads to two places at once.", nodeId: from.id });
    seenEdges.add(key);
  }

  for (const node of nodes) {
    if (!isBranching(node)) continue;
    for (const branch of branchesOf(node)) {
      if (!def.edges.some((e) => e.from === node.id && e.kind === branch.kind)) {
        issues.push({ code: "missing_branch", message: `Add a step for "${branch.label}", or End.`, nodeId: node.id });
      }
    }
  }

  if (hasCycle(def)) issues.push({ code: "cycle", message: "Steps can't loop back to an earlier step." });

  if (triggerNode) {
    const seen = reachable(def, triggerNode.id);
    for (const node of nodes) {
      if (!seen.has(node.id)) issues.push({ code: "unreachable", message: "This step isn't connected.", nodeId: node.id });
    }
  }

  const startedBy = triggerNode ? steps.get(triggerNode.id) : undefined;
  for (const node of nodes) {
    const step = steps.get(node.id);
    if (step && startedBy && !fitsTrigger(step, startedBy)) issues.push({ code: "wrong_trigger", message: `"${step.label}": ${triggerNeeded(step)}`, nodeId: node.id });
  }

  const stepCount = nodes.filter((node) => isCountedStep(node, triggerNode?.id ?? null)).length;
  if (stepCount > limits.maxSteps) {
    issues.push({ code: "too_many_steps", message: `Your plan allows ${limits.maxSteps} steps; this workflow has ${stepCount}.` });
  }

  const every = listVariables(definition);
  for (const node of nodes) {
    const step = steps.get(node.id);
    if (!step) continue;
    // A step has the values from before it; the trigger's own filter reads the event it starts on.
    const available = step.kind === "trigger" ? every.filter((v) => v.nodeId === undefined || v.nodeId === node.id) : variablesBefore(definition, node.id);
    const missing = variablesUsed(step, node.config).find(
      ({ path, own }) => !isStatePath(path) && !available.some((v) => v.path === path) && !(own && every.some((v) => v.nodeId === node.id && v.path === path)),
    )?.path;
    if (missing === undefined) continue;
    const message = every.some((v) => v.path === missing)
      ? "A value used here comes from a step that doesn't run before this one. Pick another value, or move the step."
      : "A value used here isn't available. Pick it again.";
    issues.push({ code: "unknown_variable", message, nodeId: node.id });
  }

  if (limits.refuseUnreadValues) {
    for (const node of nodes) {
      const step = steps.get(node.id);
      for (const field of step ? visibleFields(step, node.config) : []) {
        const [problem] = textsIn(field.input, node.config[field.key]).flatMap((text) => unreadValueProblem(text) ?? []);
        if (problem) issues.push({ code: "unknown_variable", message: `"${step?.label}": ${problem}`, nodeId: node.id, field: field.key });
      }
    }
  }

  const variables = new Map(every.map((v) => [v.path, v]));
  for (const node of nodes) {
    const step = steps.get(node.id);
    if (!step) continue;
    if (sound.has(node.id)) {
      for (const problem of discordProblems(node, { step, def: definition, variables })) {
        issues.push({ code: "wrong_value", nodeId: node.id, ...problem, message: `"${step.label}": ${problem.message}` });
      }
    }
    const checks = conditionsIn(step, node.config).flatMap(conditionLeaves);
    if (checks.some((check) => !isFinishedCheck(check, variables.get(check.field)?.options))) {
      issues.push({
        code: "unfinished_check",
        message: `"${step.label}" has a check with nothing to compare with. Fill it in, or pick "is empty" or "has a value".`,
        nodeId: node.id,
      });
    }
  }

  // Left empty it means the person who starts the workflow; without one the step would be skipped on every run.
  if (triggerNode && !startingPerson(definition)) {
    for (const node of nodes) {
      const step = steps.get(node.id);
      if (step?.fields.some((field) => field.emptyIsStarter && !node.config?.[field.key])) {
        issues.push({ code: "nobody", message: `"${step.label}": Pick whose value this is. No viewer starts this workflow.`, nodeId: node.id });
      }
    }
  }

  if (limits.mediaPrefix !== undefined) {
    const prefix = limits.mediaPrefix;
    // Their own file, or a photo an earlier step made: that lands in their media too.
    const isOwn = (url: string) => url.startsWith(prefix) || variables.get(onlyValuePath(url) ?? "")?.picture === true;
    for (const node of nodes) {
      const step = steps.get(node.id);
      if (step && mediaLinks(step, node.config).some((url) => !isOwn(url))) {
        issues.push({ code: "foreign_media", message: "Pick this step's file again from your media.", nodeId: node.id });
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    definition,
    trigger:
      triggerNode && startedBy?.kind === "trigger"
        ? { nodeId: triggerNode.id, type: triggerNode.type, event: startedBy.event, config: triggerNode.config }
        : null,
    stepCount,
  };
}
