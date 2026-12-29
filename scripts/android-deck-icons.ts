/**
 * Makes the phone app's copy of the button pictures in
 * packages/workflows/src/catalog/button.ts: a vector drawable for each and
 * DeckIcons.kt, the list of them. Run after changing that list:
 *
 *   bun scripts/android-deck-icons.ts
 */
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUTTON_ICONS } from "../packages/workflows/src/catalog/button";

type Shape = [tag: string, attributes: Record<string, string>];

const ROOT = join(import.meta.dir, "..");
const APP = join(ROOT, "mobile/android/app/src/main");
const DRAWABLES = join(APP, "res/drawable");
const LUCIDE = join(dirname(Bun.resolveSync("lucide-react/package.json", join(ROOT, "apps/web-streamwizard"))), "dist/esm/icons");

/** A lucide shape as path data: a drawable has nothing else. */
function pathData([tag, a]: Shape): string {
  const n = (key: string) => Number(a[key] ?? 0);
  const round = (value: number) => Number(value.toFixed(3));
  switch (tag) {
    case "path":
      return a.d!;
    case "line":
      return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`;
    case "circle":
    case "ellipse": {
      const rx = a.r ? n("r") : n("rx");
      const ry = a.r ? n("r") : n("ry");
      return `M${round(n("cx") - rx)} ${n("cy")}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`;
    }
    case "rect": {
      const [x, y, w, h, r] = [n("x"), n("y"), n("width"), n("height"), n("rx") || n("ry")];
      const corner = (dx: number, dy: number) => (r ? `a${r} ${r} 0 0 1 ${dx} ${dy}` : "");
      return `M${round(x + r)} ${y}h${round(w - 2 * r)}${corner(r, r)}v${round(h - 2 * r)}${corner(-r, r)}h${round(2 * r - w)}${corner(-r, -r)}v${round(2 * r - h)}${corner(r, -r)}z`;
    }
    case "polyline":
    case "polygon":
      return `M${a.points!.trim().split(/[ ,]+/).join(" ")}${tag === "polygon" ? "z" : ""}`;
    default:
      throw new Error(`Unknown shape ${tag}`);
  }
}

const drawable = (icon: string) => `ic_deck_${icon.replaceAll("-", "_")}`;

for (const file of readdirSync(DRAWABLES)) if (file.startsWith("ic_deck_")) rmSync(join(DRAWABLES, file));

for (const { value } of BUTTON_ICONS) {
  const { __iconNode: shapes } = (await import(join(LUCIDE, `${value}.mjs`))) as { __iconNode: Shape[] };
  const paths = shapes.map(
    (shape) => `    <path
        android:pathData="${pathData(shape)}"
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
`,
  );
  writeFileSync(
    join(DRAWABLES, `${drawable(value)}.xml`),
    `<?xml version="1.0" encoding="utf-8"?>
<!-- Lucide icon "${value}" (ISC), made by scripts/android-deck-icons.ts. Compose Icon tints it. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
${paths.join("")}</vector>
`,
  );
}

writeFileSync(
  join(APP, "java/com/streamwizard/irl/ui/screens/live/DeckIcons.kt"),
  `package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.R

/** The pictures a workflow button can have, by the website's name. Made by scripts/android-deck-icons.ts. */
internal val DECK_ICONS = mapOf(
${BUTTON_ICONS.map(({ value }) => `    "${value}" to R.drawable.${drawable(value)},\n`).join("")})
`,
);
console.log(`${BUTTON_ICONS.length} pictures`);
