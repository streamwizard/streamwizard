import { Window } from "happy-dom";

// Only for tests: a page in a small browser, and in place of PostHog a list
// of everything the SDK sent. posthog-js and its recorder are the real ones,
// so a test sees what that version really sends with our settings.
//
// There is one page per run, because the SDK holds on to the window it found
// when it was first imported (test/setup.ts).

export interface SentEvent {
  event: string;
  properties: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

const page = new Window({
  url: "https://streamwizard.org/",
  settings: {
    disableIframePageLoading: true,
    handleDisabledFileLoadingAsSuccess: true,
    navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36" },
  },
});
// The recorder looks for this one on the window.
Object.assign(page, { Object });
// The SDK sends nothing for a browser it takes for a bot.
Object.defineProperty(page.navigator, "webdriver", { value: false });
// The SDK reads attributes by walking the keys of this list. In a browser
// those are the numbers only; happy-dom adds a key per name.
const attributes = Object.getOwnPropertyDescriptor(page.Element.prototype, "attributes")?.get;
Object.defineProperty(page.Element.prototype, "attributes", {
  get(this: Element) {
    return [...(attributes?.call(this) as NamedNodeMap)];
  },
});

const arrived: SentEvent[] = [];
let decoding = Promise.resolve();

const gunzip = (bytes: Uint8Array<ArrayBuffer>) => new TextDecoder().decode(Bun.gunzipSync(bytes));

// The recorder zips the large pieces of a recording one by one.
function unzipRecording(sent: SentEvent): SentEvent {
  if (sent.event !== "$snapshot") return sent;
  const pieces = sent.properties.$snapshot_data as { data: unknown }[];
  const readable = pieces.map(({ data, ...rest }) => ({
    ...rest,
    data: typeof data === "string" ? (JSON.parse(gunzip(Uint8Array.from(Buffer.from(data, "latin1")))) as unknown) : data,
  }));
  return { ...sent, properties: { ...sent.properties, $snapshot_data: readable } };
}

async function readBody(body: BodyInit | null | undefined): Promise<void> {
  const bytes = new Uint8Array(await new Response(body).arrayBuffer());
  const text = bytes[0] === 0x1f ? gunzip(bytes) : new TextDecoder().decode(bytes);
  // One event or a list of them, on its own or under `batch`.
  const parsed = JSON.parse(text) as SentEvent | SentEvent[] | { batch: SentEvent[] };
  arrived.push(...("batch" in parsed ? parsed.batch : [parsed].flat()).map(unzipRecording));
}

// The settings of our PostHog project: clicks and recordings are on.
const PROJECT = { autocapture_opt_out: false, sessionRecording: { endpoint: "/s/" } };

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (init?.method === "POST") decoding = decoding.then(() => readBody(init.body));
  return Promise.resolve(Response.json(String(url).includes("/config") ? PROJECT : { status: 1 }));
}

const GLOBALS: Record<string, unknown> = {
  window: page,
  document: page.document,
  navigator: page.navigator,
  location: page.location,
  localStorage: page.localStorage,
  sessionStorage: page.sessionStorage,
  Event: page.Event,
  MouseEvent: page.MouseEvent,
  fetch: fakeFetch,
  XMLHttpRequest: undefined,
  // For the recorder.
  Document: page.Document,
  Element: page.Element,
  HTMLElement: page.HTMLElement,
  HTMLFormElement: page.HTMLFormElement,
  MutationObserver: page.MutationObserver,
  Node: page.Node,
  ShadowRoot: page.ShadowRoot,
};

/** The SDK does part of its work a moment later. */
export async function until(done: () => boolean, what: () => string): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    await decoding;
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`waited in vain for ${what()}`);
}

export function openTestBrowser() {
  const before = Object.keys(GLOBALS).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(GLOBALS)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return {
    goTo(address: string, title = "") {
      page.happyDOM.setURL(new URL(address, "https://streamwizard.org").href);
      page.document.title = title;
    },
    show(html: string) {
      page.document.body.innerHTML = html;
    },
    click(selector: string) {
      const found = page.document.querySelector(selector);
      if (!found) throw new Error(`nothing matches ${selector}`);
      found.dispatchEvent(new page.MouseEvent("click", { bubbles: true, composed: true }));
    },
    /** The SDK sends what it still holds, such as a recording. */
    leave() {
      page.dispatchEvent(new page.Event("beforeunload"));
    },
    /** Everything PostHog received since the last call, once `event` is there. */
    async received(event: string): Promise<SentEvent[]> {
      await until(
        () => arrived.some((one) => one.event === event),
        () => `${event}, got: ${arrived.map((one) => one.event).join(", ") || "nothing"}`,
      );
      return arrived.splice(0);
    },
    close() {
      for (const [name, descriptor] of before) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    },
  };
}
