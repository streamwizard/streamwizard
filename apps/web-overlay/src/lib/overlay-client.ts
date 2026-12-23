/** The object OBS adds to every page in a browser source. */
type ObsWindow = Window & { obsstudio?: { pluginVersion?: string } };

export function obsApi(win: Window): ObsWindow["obsstudio"] {
  return (win as ObsWindow).obsstudio;
}

/** Where the page is open: an OBS browser source, a frame in another page, or a window of its own. */
export function overlayClient(win: Window): "obs" | "embed" | "browser" {
  if (obsApi(win)) return "obs";
  return win.self !== win.top ? "embed" : "browser";
}

/**
 * The names in Chromium's own list that say nothing about a browser: the engine
 * itself, an app's web view, and the one made-up name it adds, such as
 * "Not/A)Brand", so nobody relies on the exact list.
 */
const NO_BROWSER_NAME = /^(Chromium|Android WebView)$|not.*brand/i;

/**
 * Whether a person has the page open in their own browser, so a message is
 * read and doesn't end up on top of a stream. Phone streaming apps and other
 * studio software draw overlays too, without telling the page the way OBS
 * does. False whenever that can't be ruled out.
 */
export function isPersonsBrowser(win: Window): boolean {
  if (overlayClient(win) !== "browser") return false;
  const { userAgent, userAgentData } = win.navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } };
  // Every browser names one of these. An iPhone app's web view leaves "Safari/" out.
  if (!/\b(Safari|Firefox)\//.test(userAgent)) return false;
  // OBS itself, the web view inside an Android app, and a browser without a screen.
  if (/\bOBS\/|; wv\)|Headless/.test(userAgent)) return false;
  // Safari and Firefox have no list of names.
  if (!/\bChrome\//.test(userAgent)) return true;
  // An app can give its web view any user agent, and StreamWizard Live uses a
  // desktop Chrome's. The list still says what it is, or is missing.
  return userAgentData?.brands?.some(({ brand }) => !NO_BROWSER_NAME.test(brand)) ?? false;
}
