import { act, type ReactNode } from "react";
import { Window } from "happy-dom";

// Only for tests: a small DOM to render a component in. Call installDom()
// before importing the component, and restore() in afterAll, because the
// globals are shared with every other test file in the run.

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "DocumentFragment",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "CustomEvent",
  "Event",
  "KeyboardEvent",
  "ClipboardEvent",
  "NodeFilter",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

export async function installDom() {
  const window = new Window({ url: "http://localhost/", settings: { disableIframePageLoading: true } });
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
  for (const name of GLOBALS) {
    const value = name === "window" ? window : (window as unknown as Record<string, unknown>)[name];
    Object.defineProperty(scope, name, { value, configurable: true, writable: true });
  }
  scope.IS_REACT_ACT_ENVIRONMENT = true;

  // React looks for a DOM when it is first imported.
  const { createRoot } = await import("react-dom/client");
  let root: ReturnType<typeof createRoot> | null = null;

  const text = () => document.body.textContent ?? "";
  const button = (name: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (one) => (one.getAttribute("aria-label") ?? one.textContent) === name,
    );
    if (!found) throw new Error(`no "${name}" button in: ${text()}`);
    return found;
  };

  return {
    /** Renders, or renders again with other props. */
    render: (node: ReactNode) =>
      act(async () => {
        root ??= createRoot(document.body.appendChild(document.createElement("div")));
        root.render(node);
      }),
    text,
    button,
    click: (name: string) => act(async () => button(name).click()),
    /** Goes on once this is true, however slow the machine is. */
    async until(done: () => boolean) {
      for (let tries = 0; tries < 400 && !done(); tries++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
      if (!done()) throw new Error(`still waiting, showing: ${text()}`);
    },
    async unmount() {
      await act(async () => root?.unmount());
      root = null;
      // Radix gives focus back a tick after a dialog or menu closes.
      await new Promise((resolve) => setTimeout(resolve, 0));
      document.body.innerHTML = "";
    },
    async restore() {
      for (const [name, descriptor] of before) {
        if (descriptor) Object.defineProperty(scope, name, descriptor);
        else delete scope[name];
      }
      delete scope.IS_REACT_ACT_ENVIRONMENT;
      await window.happyDOM.close();
    },
  };
}
