import { Window } from "happy-dom";
import { act, type ReactNode } from "react";

// A small DOM to render a component in. Call installDom() before importing the
// component: React and Radix look for a DOM when they are first imported.

const GLOBALS = ["window", "document", "location", "navigator", "localStorage", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLIFrameElement", "DocumentFragment", "MutationObserver", "ResizeObserver", "CustomEvent", "Event", "NodeFilter", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"] as const;

export async function installDom() {
  const window = new Window({ url: "http://localhost/" });
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
  for (const name of GLOBALS) Object.defineProperty(scope, name, { value: name === "window" ? window : window[name], configurable: true, writable: true });
  scope.IS_REACT_ACT_ENVIRONMENT = true;

  const { createRoot, hydrateRoot } = await import("react-dom/client");
  let root: ReturnType<typeof createRoot> | null = null;
  const newBox = () => document.body.appendChild(document.createElement("div"));
  const text = () => document.body.textContent ?? "";

  return {
    /** Renders, or renders again with other props. */
    show: (node: ReactNode) =>
      act(async () => {
        root ??= createRoot(newBox());
        root.render(node);
      }),
    /** Takes over a page the server rendered, and returns what React had to correct in it. */
    async hydrate(html: string, node: ReactNode) {
      const corrected: unknown[] = [];
      const box = newBox();
      box.innerHTML = html;
      await act(async () => {
        root = hydrateRoot(box, node, { onRecoverableError: (error) => corrected.push(error) });
      });
      return corrected;
    },
    text,
    click: (name: string) => {
      const found = [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name);
      if (!found) throw new Error(`no "${name}" button in: ${text()}`);
      return act(async () => found.click());
    },
    async unmount() {
      await act(async () => root?.unmount());
      root = null;
      // Radix gives focus back a tick after a dialog closes.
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

/** A promise a test answers when it wants to. */
export function later<T>() {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, answer: (value: T) => act(async () => settle(value)) };
}
