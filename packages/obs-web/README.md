# @repo/obs-web

Browser-side Cloud OBS pieces shared by web-streamwizard and web-admin: the OBS desktop viewer, ws-ticket minting, the obs-websocket hook and the auto switcher forms.

The viewer, the tickets, the obs-websocket hook and the settings form are exported from the package root (`@repo/obs-web`); the smaller auto switcher pieces have their own subpath. The package reads no env variables: apps pass the node's `apiUrl` (from a trusted server-side lookup, never the query string) and a function that returns a node token.

## OBS desktop viewer (`src/viewer/`)

`CloudOBSViewer` shows an instance's Selkies viewer in a cross-origin `<iframe>` on the node's own origin and draws our header and controls around it. The Selkies client never runs on an app's origin. Clipboard sync is Selkies' own (Ctrl+C and Ctrl+V inside the frame, in Chromium, Firefox and Safari); the frame gets `clipboard-read` and `clipboard-write` through its `allow` attribute. With `clipboardRead={false}` (web-admin) it gets no `clipboard-read`: copy and paste within the desktop still work and what is copied there still reaches your clipboard, but in Chromium Ctrl+V doesn't paste what you copied on your own computer.

1. Probes `HEAD <viewerRoot>` until the node answers 200 (`readiness.ts`; no ticket is spent while OBS starts).
2. Mints a ticket (`getViewerUrl`, built on `mintSelkiesViewerUrl`) and frames `<viewerRoot>#token=<ticket>`.
3. Pairs with the relay that obs-instance-manager serves in the page (`relay-protocol.ts`, Zod-parsed, node origin and frame window checked). Mute, volume and Actual size (Selkies' `setScaleLocally`: one desktop pixel per screen pixel instead of stretched to the frame) go through it. When the relay reports the browser's autoplay rule holding the sound back, the header says to click inside OBS (a click on our page doesn't reach the frame, so there is no button for it).
4. When the relay reports `viewer-expired`, mints a new ticket and mounts a new frame, spaced and capped by `reconnect-guard.ts`.

Against a node without the relay, the viewer shows the frame with Full screen and Reconnect only. The protocol is documented in obs-instance-manager's `docs/PANEL_INTEGRATION.md`.

Other viewer exports: `selkiesViewerRoot()` (the page URL without a ticket), `CloudOBSViewerPlaceholder` (the window before the node is known) and `openViewerWindow()` (opens or reuses the popup without a handle back to the opener).

## Other entry points

- `ws-ticket.ts`: `mintWsUrl()` and `mintSelkiesViewerUrl()`, single-use tickets from the node, minted with a node token.
- `use-obs-websocket.ts`: obs-websocket connection hook. `connect-loop.ts` decides when it dials, tries again and gives up.
- `auto-switcher-form.tsx`: the whole auto switcher settings page (status block, place cards, scenes, options, save bar). The app passes the server actions. The other `auto-switcher-*` files are its parts.

Subpaths, for a page that needs only a part and should not load the form:

- `@repo/obs-web/auto-switcher-place`: the place cards and the frozen time.
- `@repo/obs-web/auto-switcher-status-text`: the status words, icons and countdown. `withProgress` works the countdown out for a status that has none (the old TypeScript switcher).
- `@repo/obs-web/auto-switcher-view`: status line, scene strip and hold, from the saved row, the status and OBS.
- `@repo/obs-web/auto-switcher-settings-list`: the rows of "All values".
- `@repo/obs-web/setting-row`: touch-sized setting rows, steppers and choice cards.

## Tests

`bun run test` in this folder.
