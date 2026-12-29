import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test, type Mock } from "bun:test";
import { act } from "react";
import type { ListedIngestNode } from "@repo/supabase/queries/ingest/nodes";
import type { ObsNode } from "@repo/supabase/queries/obs-nodes/nodes";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
const { toast } = await import("sonner");
const toastError = spyOn(toast, "error");
// The timers that end the wait for an answer: kept here and run by hand.
let limits: (() => void)[] = [];
const { setTimeout: realSetTimeout } = globalThis;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
  if (ms < 30_000) return realSetTimeout(run, ms);
  limits.push(run);
}) as unknown as typeof setTimeout);

const obs = await import("@/actions/nodes/obs");
const ingest = await import("@/actions/nodes/ingest");
/** The same test runs both kinds, so the answers are loosely typed. */
type Action = Mock<() => Promise<unknown>>;
const obsActions = {
  create: spyOn(obs, "createNodeAction") as unknown as Action,
  update: spyOn(obs, "updateNodeAction") as unknown as Action,
  remove: spyOn(obs, "deleteNodeAction") as unknown as Action,
};
const ingestActions = {
  create: spyOn(ingest, "createIngestNodeAction") as unknown as Action,
  update: spyOn(ingest, "updateIngestNodeAction") as unknown as Action,
  remove: spyOn(ingest, "deleteIngestNodeAction") as unknown as Action,
};
const keys = await import("@/actions/nodes/keys");
const replaceKey = spyOn(keys, "replaceNodeKeyAction");
const revokeKey = spyOn(keys, "revokeNodeKeyAction");
const { NO_ANSWER_MESSAGE, REQUEST_FAILURE_MESSAGES } = await import("@/lib/actions/request-failure");
const { NodesSection } = await import("@/components/obs/nodes-section");
const { IngestNodesSection } = await import("@/components/ingest/ingest-nodes-section");

const shared = { id: "4d9f3f0e-5f5c-4d0b-9f0e-0f6f3c1d2a10", name: "box-1", status: "linked", created_at: "2026-12-01T12:00:00Z" };
const obsNode = { ...shared, api_url: "http://100.64.0.10:3000", max_instances: 4 } as ObsNode;
const ingestNode = { ...shared, max_concurrent_sessions: null, nic_capacity_mbps: 2500, public_hostname: null } as ListedIngestNode;

const keyStates = { [shared.id]: { since: "2026-12-01T12:00:00Z", replacementWaits: false } };

const KINDS = [
  {
    kind: "OBS",
    of: "obs",
    section: <NodesSection initialNodes={[obsNode]} initialKeyStates={keyStates} error={null} healthByNodeId={{}} />,
    ...obsActions,
    created: { ...obsNode, id: "2", name: "box-2", status: "pending" },
  },
  {
    kind: "ingest",
    of: "ingest",
    section: <IngestNodesSection initialNodes={[ingestNode]} initialKeyStates={keyStates} error={null} />,
    ...ingestActions,
    created: { ...ingestNode, id: "2", name: "box-2", status: "pending" },
  },
];

const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const type = (value: string) =>
  act(async () => {
    const field = dialog()!.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const isOff = (name: string) => (dom.button(name) as HTMLButtonElement).disabled;
const runOutOfTime = () => act(async () => limits.splice(0).forEach((end) => end()));
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  limits = [];
  toastError.mockClear();
});
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

describe.each(KINDS)("$kind nodes", ({ of, section, create, update, remove, created }) => {
  test("a new node joins the list, with its install command", async () => {
    create.mockResolvedValue({ data: { node: created, rawToken: "t", installCommand: "curl | sh" }, error: null });
    await dom.render(section);
    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("curl | sh");
    expect(dom.text()).toContain("box-2");
  });

  test("a request that fails leaves every dialog usable", async () => {
    for (const action of [create, update, remove]) action.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await dom.render(section);

    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    expect(isOff("Create node")).toBe(false);
    await dom.click("Close");
    await dom.until(() => !dialog());

    await dom.click("Edit");
    await dom.click("Save changes");
    expect(isOff("Save changes")).toBe(false);
    await dom.click("Close");
    await dom.until(() => !dialog());

    await dom.click("Delete");
    await type("box-1");
    await act(async () => dialog()!.querySelectorAll("button")[1]!.click());
    expect(isOff("Keep it")).toBe(false);
    await dom.click("Keep it");
    await dom.until(() => !dialog());

    expect(toastError.mock.calls.map(([text]) => text)).toEqual(Array(3).fill(REQUEST_FAILURE_MESSAGES.unreachable));
  });

  test("a delete that is never answered ends with a message, and the dialog closes", async () => {
    remove.mockImplementation(never);
    await dom.render(section);
    await dom.click("Delete");
    await type("box-1");
    await act(async () => dialog()!.querySelectorAll("button")[1]!.click());
    expect(isOff("Keep it")).toBe(true);
    await runOutOfTime();
    expect(toastError.mock.calls).toEqual([[NO_ANSWER_MESSAGE, { id: undefined }]]);
    await dom.click("Keep it");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("box-1");
  });

  test("a create that is never answered ends with a message, and can be tried again", async () => {
    create.mockImplementation(never);
    await dom.render(section);
    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    expect(isOff("Creating…")).toBe(true);
    await runOutOfTime();
    expect(toastError.mock.calls).toEqual([[NO_ANSWER_MESSAGE, { id: undefined }]]);
    expect(isOff("Create node")).toBe(false);
  });

  test("a new key is shown once, in its command, and the list says it waits", async () => {
    replaceKey.mockResolvedValue({ data: { status: "linked", command: "printf new-key" }, error: null });
    await dom.render(section);
    await dom.click("Key");
    expect(dialog()!.textContent).toContain("The old key works until the node signs in with the new one");
    await dom.click("Make a new key");
    await dom.until(() => !dialog());
    expect(replaceKey.mock.calls.at(-1)).toEqual([{ kind: of as "obs" | "ingest", nodeId: shared.id }]);
    expect(dom.text()).toContain("printf new-key");
    expect(dom.text()).toContain("New key not used yet");

    await dom.click("I've saved it");
    expect(dom.text()).not.toContain("printf new-key");
  });

  test("a key is revoked after a second click, and a new one brings the node back", async () => {
    revokeKey.mockResolvedValue({ error: null });
    replaceKey.mockResolvedValue({ data: { status: "pending", command: "printf new-key" }, error: null });
    await dom.render(section);
    await dom.click("Key");
    revokeKey.mockClear();
    await dom.click("Revoke key");
    expect(revokeKey).not.toHaveBeenCalled();
    await dom.click("Yes, revoke it");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("Key revoked");

    await dom.click("Key");
    expect(dialog()!.textContent).toContain("This key is revoked: the node can't sign in.");
    await dom.click("Make a new key");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("Waits for its new key");
  });

  test("a revoke takes away the command of that node only", async () => {
    create.mockResolvedValue({ data: { node: created, rawToken: "t", installCommand: "curl | sh" }, error: null });
    replaceKey.mockResolvedValue({ data: { status: "linked", command: "printf new-key" }, error: null });
    revokeKey.mockResolvedValue({ error: null });
    const revoke = async () => {
      await dom.click("Key");
      await dom.click("Revoke key");
      await dom.click("Yes, revoke it");
      await dom.until(() => !dialog());
    };
    // The new node isn't installed, so the only Key button is the other node's.
    await dom.render(section);
    await dom.click("Add node");
    await type("box-2");
    await dom.click("Create node");
    await dom.until(() => !dialog());
    await revoke();
    expect(dom.text()).toContain("curl | sh");

    await dom.unmount();
    await dom.render(section);
    await dom.click("Key");
    await dom.click("Make a new key");
    await dom.until(() => !dialog());
    expect(dom.text()).toContain("printf new-key");
    await revoke();
    expect(dom.text()).not.toContain("printf new-key");
  });

  test("a key request that fails or is never answered leaves the dialog usable", async () => {
    replaceKey.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    revokeKey.mockImplementation(never);
    await dom.render(section);
    await dom.click("Key");
    await dom.click("Make a new key");
    expect(isOff("Make a new key")).toBe(false);

    await dom.click("Revoke key");
    await dom.click("Yes, revoke it");
    expect(isOff("Revoking…")).toBe(true);
    await runOutOfTime();
    expect(toastError.mock.calls.map(([text]) => text)).toEqual([REQUEST_FAILURE_MESSAGES.unreachable, NO_ANSWER_MESSAGE]);
    await dom.click("Close");
    await dom.until(() => !dialog());
  });
});

test("a node that was never installed has no key to replace", async () => {
  await dom.render(<IngestNodesSection initialNodes={[{ ...ingestNode, status: "pending" }]} initialKeyStates={{}} error={null} />);
  expect(dom.text()).toContain("Not linked yet");
  expect(() => dom.button("Key")).toThrow();
});

test("a feed address outside the tailnet is named in the list", async () => {
  const at = (tailscale_ip: string) => (
    <IngestNodesSection key={tailscale_ip} initialNodes={[{ ...ingestNode, tailscale_ip }]} initialKeyStates={keyStates} error={null} />
  );
  await dom.render(at("100.64.0.9"));
  expect(dom.text()).not.toContain("isn't a Tailscale address");
  await dom.render(at("192.168.1.20"));
  expect(dom.text()).toContain("OBS fetches streams from 192.168.1.20, which isn't a Tailscale address");
});

test("the network speed of an ingest node is in its form, and is saved with it", async () => {
  ingestActions.update.mockResolvedValue({ data: ingestNode, error: null });
  await dom.render(<IngestNodesSection initialNodes={[ingestNode]} initialKeyStates={{}} error={null} />);
  await dom.click("Edit");
  expect(document.querySelector<HTMLInputElement>("#ingest-node-nic-capacity")!.value).toBe("2500");
  await dom.click("Save changes");
  expect(ingestActions.update).toHaveBeenLastCalledWith(ingestNode.id, expect.objectContaining({ nic_capacity_mbps: 2500 }));
});
