# @repo/ui

The buttons, dialogs, forms and overlay widgets our apps share. Built with [shadcn/ui](https://ui.shadcn.com) and Tailwind CSS.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/ui` | All basic components. For client components |
| `@repo/ui/components/ui/<name>` | One basic component. Use this in server components, it keeps the page small |
| `@repo/ui/overlay` | The overlay widgets, as viewers see them |
| `@repo/ui/overlay-schemas` | The settings each widget has |
| `@repo/ui/chat` | The chat view |
| `@repo/ui/message-builder` | The Discord message builder |
| `@repo/ui/components/discord/<name>` | What the Discord settings pages are made of: `pickers` for channels and roles, `setting-row`, `save-bar`. On the server, `options` makes the lists for the pickers |

The widgets here only draw. The apps get the data and pass it in, so the editor and the real overlay always look the same.

Colors and spacing come from the [branding guide](../../docs/branding.md).

## Settings

It reads no settings (env variables).

## Who uses it

`web-streamwizard`, `web-admin` and `web-overlay`.
