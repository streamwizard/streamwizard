/**
 * Generates apps/docs/widgets/api/events.mdx from the same sources the widget
 * editor's autocomplete uses:
 *  - packages/types/src/overlay-ws.ts                    -> which listener string maps to which payload type
 *  - packages/schemas/src/widgets/editor-declarations.ts -> the payload type definitions (zod-derived)
 * The editor knows Twitch's whole catalogue. This page lists only what reaches
 * a widget: the Twitch events we subscribe to for the bot, which sends each of
 * them on to the overlays (src/subscriptions.ts), and our own events.
 *
 * It lives here and not in packages/schemas because this package depends on the
 * other two, so CI runs the test for a change in any of the three.
 *
 * Run from packages/twitch-eventsub:  bun run scripts/generate-widget-event-docs.ts
 * Commit the output. Re-run whenever the subscriptions or event schemas change.
 */

import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { WIDGET_EDITOR_DECLARATIONS } from "@repo/schemas/widgets/editor-declarations";
import { EVENTS_A_CUSTOM_WIDGET_NAMES } from "@repo/schemas/widgets/overlay-events";
import { CONDUIT_SUBSCRIPTIONS } from "../src/subscriptions";

const repoRoot = join(import.meta.dir, "../../..");
const overlayWsSource = readFileSync(join(repoRoot, "packages/types/src/overlay-ws.ts"), "utf8");
export const outPath = join(repoRoot, "apps/docs/widgets/api/events.mdx");

const subscribed = new Set<string>(CONDUIT_SUBSCRIPTIONS.map(({ type }) => type));

// listener string -> payload type name, from the OverlaySocketMessage union
const allListeners: Array<{ listener: string; payloadType: string }> = [];
for (const match of overlayWsSource.matchAll(/\{ type: "([^"]+)";\s+(?:status: "connected";\s+)?payload: (\w+) \}/g)) {
  const [, listener, payloadType] = match;
  if (!allListeners.some((e) => e.listener === listener)) {
    allListeners.push({ listener: listener!, payloadType: payloadType! });
  }
}
// Not in that union. We subscribe to version 2.
allListeners.push({ listener: "automod.message.hold", payloadType: "AutomodMessageHoldV2Event" });
const listenerMap = allListeners.filter(({ listener }) => listener.startsWith("streamwizard.") || subscribed.has(listener));

// payload type name -> its declaration text, from the generated .d.ts string
const typeDefs = new Map<string, string>();
for (const block of WIDGET_EDITOR_DECLARATIONS.split(/\n(?=type )/)) {
  const nameMatch = block.match(/^type (\w+) =/);
  if (nameMatch) typeDefs.set(nameMatch[1]!, block.trim());
}

const named = EVENTS_A_CUSTOM_WIDGET_NAMES.filter((listener) => subscribed.has(listener));

const sections: string[] = [];
let missing = 0;
for (const { listener, payloadType } of listenerMap) {
  const def = typeDefs.get(payloadType);
  if (!def) {
    missing++;
    continue;
  }
  sections.push(`## \`${listener}\`

\`\`\`ts
${def}
\`\`\`
`);
}

export const page = `---
title: "Event reference"
description: "Every event your widget can receive, with its exact payload shape."
---

{/* GENERATED FILE - do not edit by hand.
    Regenerate from packages/twitch-eventsub: bun run scripts/generate-widget-event-docs.ts */}

Every event arrives through the \`onEventReceived\` listener. \`detail.listener\`
is the event name below, \`detail.event\` is the payload. The widget editor
autocompletes all of these, so you rarely need to memorize them.

\`\`\`js
addEventListener('onEventReceived', (e) => {
  if (e.detail.listener === 'channel.follow') {
    console.log(e.detail.event.user_name, 'just followed');
  }
});
\`\`\`

Events prefixed \`streamwizard.\` come from StreamWizard itself (GPS, ingest
stats, and other IRL data). The rest are Twitch EventSub payloads, relayed
as-is. One more isn't listed below: \`streamwizard.user_state\`, which arrives when
your [channel state](/widgets/state#live-updates-subscribe) changes.

The editor also autocompletes Twitch events that aren't on this page. Those
don't reach your widget.

## When you go live

\`stream.online\` and \`stream.offline\` don't reach your widget either. Use
[channel state](/widgets/state#server-written-keys) instead: \`sys.is_live\` is
\`true\` while you're live, and your widget hears about it when it changes.

\`\`\`js
StreamWizard.userState.subscribe('sys.is_live', (live) => {
  console.log(live ? 'We are live' : 'Stream ended');
});
\`\`\`

## Events that need an extra permission

A few events only arrive after you've given StreamWizard one more Twitch
permission. It asks for it when you turn on something that uses it:

- \`channel.ban\`, \`channel.vip.add\` and \`channel.moderator.add\`: the
  [alert](/overlays/alerts) for a ban, a new VIP or a new mod.
- \`automod.message.hold\` and \`channel.unban_request.create\`: a workflow that
  starts when AutoMod holds a message or someone asks to be unbanned.

## Events you have to name

Some events are for you and your moderators. On stream, your widget only gets
those when its code has the full name written out, like
\`listener === 'automod.message.hold'\`. A name you build in pieces doesn't
count. Refresh the browser source in OBS after you add one. These are the ones:

${named.map((listener) => `- \`${listener}\``).join("\n")}

Everything else arrives whether you name it or not.

${sections.join("\n")}`;

if (import.meta.main) {
  writeFileSync(outPath, page);
  console.log(`Wrote ${outPath}: ${sections.length} events (${missing} without a payload type in the declarations, skipped)`);
}
