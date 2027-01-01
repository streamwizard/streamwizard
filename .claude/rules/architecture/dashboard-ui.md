---
paths:
  - "apps/web-streamwizard/src/app/*/dashboard/**"
  - "apps/web-streamwizard/src/app/*/deck/**"
  - "apps/web-streamwizard/src/app/*/obs-viewer/**"
  - "apps/web-streamwizard/src/components/clips/**"
  - "apps/web-streamwizard/src/components/commands/**"
  - "apps/web-streamwizard/src/components/deck/**"
  - "apps/web-streamwizard/src/components/discord/**"
  - "apps/web-streamwizard/src/components/irl/**"
  - "apps/web-streamwizard/src/components/layout/**"
  - "apps/web-streamwizard/src/components/marketing-consent/**"
  - "apps/web-streamwizard/src/components/media/**"
  - "apps/web-streamwizard/src/components/onboarding/**"
  - "apps/web-streamwizard/src/components/overlays/**"
  - "apps/web-streamwizard/src/components/settings/**"
  - "apps/web-streamwizard/src/components/shared/**"
  - "apps/web-streamwizard/src/components/stream/**"
  - "apps/web-streamwizard/src/components/values/**"
  - "apps/web-streamwizard/src/components/vods/**"
  - "apps/web-streamwizard/src/components/widgets/**"
  - "apps/web-streamwizard/src/components/workflows/**"
---

# Dashboard UI

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

How a page of the streamer dashboard looks and behaves. Brand values (tokens, type, radius, motion) are in [branding.md](../../../docs/branding.md), words in [tone_of_voice.md](../../../docs/tone_of_voice.md), and where a file goes in [web-apps.md](web-apps.md). Public pages and web-admin are not covered here.

**The goal:** a streamer sees within a few seconds what this page is, how things are going, and what to do next. When in doubt, take something away.

## Page

- **Every page starts with the same header:** one `<h1>`, at most one sentence under it, and the page's main button on the right (under the text on a phone).

  ```tsx
  <div className="flex flex-wrap items-start justify-between gap-4">
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold tracking-tight">Workflows</h1>
      <p className="text-sm text-muted-foreground">Let StreamWizard react to your chat for you.</p>
    </div>
    <Button>New workflow</Button>
  </div>
  ```

- **One width for every page: `mx-auto w-full max-w-7xl`.** It is centered, so on a wide screen the empty space is the same on both sides, and the title stays in place when you go from page to page. Only editors (overlay, workflow) are full bleed, through `FULL_BLEED_ROUTES` in `dashboard-frame.tsx`.
- **Narrow the content, not the page.** Text fields and paragraphs stop at `max-w-3xl`, inside the page's width.
- **Fill the width with something useful, or let the main thing take it.** From `xl` a second column can hold what helps with the first: `xl:grid-cols-[minmax(0,1fr)_22rem]`. Below that it goes under it. Start such a grid with `grid-cols-1`, or one long name makes the page scroll sideways on a phone.
- **What the streamer has comes first and stands out most.** Suggestions, templates and tips are quieter: no border, in the second column or lower down. Only when there is nothing yet do they become the page.
- **The frame adds the page padding.** A page adds none of its own.
- **Never put a whole page in a card.** The page background is the page.
- **A page inside a section** has a link back to it above the title: `ArrowLeft` and the name of that page.

## Space and grouping

- **`space-y-8` between sections, `space-y-3` from a section's heading to its content,** `gap-4` between cards in a grid. Less space inside a group than around it.
- **Group with space and a heading first.** Use a `Card` for one thing that stands on its own (a stat, a form, an overlay), not to decorate a line of text.
- **No card in a card.** Split the inside with `divide-y` or space.
- **Cards are the `Card` component.** Never a `div` with its own border, background and shadow. A light mode fix goes in `globals.css`, not on one card.
- **Things of the same kind:** a list of rows (`divide-y`) for things you open or switch, a `Table` to compare columns, a grid only when the picture matters (clips, overlays).
- **A table of things the streamer made** is built from `components/shared/table/`: search and filter above it, sorting on every column, a row that opens when you press it, and a bar to delete the ticked ones. Under `@4xl` each row is a small block. Commands and Workflows are the examples.

## Text

| Use | Classes |
|---|---|
| Page title (`h1`) | `text-2xl font-semibold tracking-tight` |
| Section heading (`h2`) | `text-lg font-semibold` |
| Card title, row title | `text-sm font-medium` or `CardTitle` |
| Normal text | `text-sm` |
| Extra details (time, count) | `text-xs text-muted-foreground` |

- **`text-xs` is the smallest size.** No `text-[11px]` or other sizes of your own.
- **`text-xs` is never for something the streamer has to read to go on.** Errors, help and instructions are `text-sm`.
- **Two weights:** `font-medium` and `font-semibold`. No `font-bold`.
- **Few words.** One sentence per explanation. Longer help goes behind a disclosure, a tooltip or a docs link. Many streamers read on a phone, and some are dyslexic.
- **Sentence case everywhere,** the sidebar too: "Overlay editor", not "Overlay Editor".
- **Numbers that change or line up** use `tabular-nums`.

## Color

- **Tokens only:** `bg-card`, `text-muted-foreground`, `border-destructive`. No Tailwind colors (`text-red-600`, `bg-purple-500`), no hex codes, no `white/[0.06]`. The only exceptions are the states below, a platform's own color on its own icon or button, and colors the streamer picked.
- **Neutral by default.** Clips, overlays and the stream bring the color. If everything on a page is quiet, the one thing that matters stands out.
- **One accent: wizard purple, `var(--color-three)`.** For the thing that is active or highlighted, at most once in a view. Not for buttons, not for small text in light mode, not for charts.
- **Charts** use `--chart-1` to `--chart-5` in order.
- **States have fixed colors and always an icon or a word too,** because not everyone sees the difference between red and green:

  | State | Text and icon |
  |---|---|
  | Good, live, connected | `text-emerald-700 dark:text-emerald-400` |
  | Needs attention | `text-amber-800 dark:text-amber-400` |
  | Broken, destructive | `text-destructive` |
  | Off, unknown | `text-muted-foreground` |

  A tinted background is `bg-emerald-500/10`, `bg-amber-500/10` or `bg-destructive/10` (the dark amber of the text turns pink there). On a tint only the icon has the color and the text is `text-foreground`: colored text there is too weak in light mode. No green, yellow or orange next to these.

## Buttons and actions

- **One filled button (`default`) in a view:** the thing most streamers came to do. The rest is `outline`, and `ghost` in rows and toolbars.
- **One bar at the bottom of a form, with one filled button.** Something that is saved and also posted doesn't get a bar for each: posting saves too, and saving alone is the `outline` button **Save for later** beside it (`components/discord/messages/post-bar.tsx`).
- **The label says what happens:** "Create overlay", not "Submit" or "OK".
- **Sizes:** default for the page's main button and in forms, `sm` in rows and cards. On a phone a button is 44 px high: `h-11 md:h-9`, or `h-11 md:h-8` for `sm`.
- **At most two actions in a row,** the rest in a menu behind an `IconButton`. Delete is always in that menu, never next to a switch. An action is never visible on hover only: on a phone there is no hover.
- **The pages of a product are in the sidebar,** each with its icon in the group of that product, like the Discord bot (`components/layout/sidebar-discord.tsx`). There is never a second list of pages or a long row of tabs beside it. The exception is Commands, whose few short lists (`components/layout/commands-tabs.tsx`) share one item in the sidebar. What those pages are about, like a Discord server, is the first button of that group, with a dropdown when there is more than one to pick from (`sidebar-discord-server.tsx`). The page has no second picker.
- **Group by job, and keep each page small.** What somebody sets up for one job is one entry in the sidebar. With more than one part it is a button that opens a menu, with a page for each part. That button is no page itself, and there is no page in between that only lists the parts: the overview says how each part is now. A job with one short form is one page.
- **A menu is for a few short choices.** A long list, or one that needs a line of explanation each, gets its own page with a search box, like "New workflow" (`workflows/new/page.tsx`).
- **Something to look through and then leave opens in a window over the page,** like the ready-made workflows (`components/workflows/library/ready-made-dialog.tsx`). It fills the screen on a phone, keeps one height, and has an address that opens it (`?library`), so links to it work.
- **Deleting or ending something asks first,** with an `AlertDialog` that names the thing and says what is lost. Never `window.confirm`. The `destructive` button is in that dialog; the button that opens it is `outline` or `ghost`.
- **What ends a whole product or server is in a red "Danger zone":** last in the sub menu when the product has one, else last on its page (`components/discord/remove-server.tsx`): a red heading, a `border-destructive/40` card and one row for each thing, with a red `outline` button that asks first.
- **While an action runs,** its button is disabled, keeps its width and shows a `Spinner`.
- **Tell how it went where the streamer is looking.** A wrong field: under the field. A result you can't see on the page: a toast. Not both.
- **A switch in a list says "On" or "Off" next to it** from `sm` up. The color alone is easy to miss.
- **A switch is never disabled because something is missing.** Press it, and it says next to it what is missing (`components/discord/feature-switch.tsx`). The first save then also switches it on.
- **The same problem on several rows is said once on top, with one button,** and each row only says that it is affected.
- **A settings panel is about what is picked.** Click another part and the panel changes with it, and the part has a line around it. It never keeps showing the settings of something else (`SideColumn` in the message builder).
- **A button that is off says why,** in text close by. Suggestions that can't be used now are left out instead of dimmed. So is anything in a list that comes with a product the account doesn't have: the workflow editor shows no Discord bot or Cloud OBS steps without them (`hasStep` in `lib/workflows/step-sheet.ts`). What is already in a saved workflow stays visible.
- **Switches save at once. Forms have a save button** and show when something isn't saved.

## Every state

A page or section that loads data is finished when all four are designed:

- **Loading:** a `Skeleton` in the shape of what comes, so nothing jumps. A `Spinner` only in a button or a small spot.
- **Empty:** the `Empty` component, with an icon, a short title, one sentence and the button that fills it. "Nothing made yet" and "nothing found for this search" are different texts; the second offers to clear the search.
- **Failed:** say what didn't load and how to try again. Never show it as empty or as zero ([errors-and-logging.md](errors-and-logging.md)).
- **Filled:** also with one item, with a hundred, and with a very long name (`truncate` or `[overflow-wrap:anywhere]`).

## Icons

- **Lucide only.** `react-icons` is for logos of other platforms (Discord, Twitch).
- **16 px** (`size-4`) next to text. Leave the size a component sets itself (`Button`, `Badge`) alone.
- **An icon helps to find something.** Don't put one in front of every heading.

## Phone, keyboard and motion

- **Every page works at 360 px wide** without scrolling sideways. A table becomes a list of rows. A tool that needs a big screen says so, and still offers what does work.
- **Everything works with the keyboard,** and focus stays visible. Every field has a `Label`; a placeholder isn't one.
- **Motion** explains a change (opening, moving). Nothing loops, apart from loading and the live dot.

## Before you call it done

1. **Look for a component first:** `@repo/ui`, then `components/shared/`. A second copy becomes a shared one ([duplicate-code.md](duplicate-code.md)).
2. **Look at the page itself,** not only the code: at 360 px and 1440 px, in dark and in light, in all four states.
3. **Put before and after screenshots in the PR,** with demo data: no stream keys, emails or viewer names.

**Current state (2026-12-29):** most pages are older than these rules. When you touch a page, bring it in line; don't copy its old style. Outside public and legal pages there are still many Tailwind colors and text sizes of its own, the page titles have different styles, and `Empty` is hardly used. The workflows overview (`workflows/page.tsx`) and the Discord bot pages (`discord/`) follow them: use those as examples, the Discord overview for a list of switches. One place still uses `window.confirm` (`obs-file-uploader.tsx`). There is no token for a good state or a warning yet, and no shared page header (web-admin has its own, `page-header.tsx`). When they are added, they replace the classes above, here and in the code.
