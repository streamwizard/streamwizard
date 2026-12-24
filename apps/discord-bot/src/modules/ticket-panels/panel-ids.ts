// The custom ids under a ticket panel in a streamer's server. A server can
// have several panels, so each button and menu names its own. StreamWizard's
// own panel keeps the "ticket:" ids of lib/tickets/ids.ts.
//
// Shape: "ticket-panel:<panel id>" for the button that asks which category and
// for the menu, and "ticket-panel:<panel id>:<category slug>" for a button of
// one category. At most 82 characters: Discord takes 100.
const NAMESPACE = "ticket-panel";

const panelId = (id: string, slug?: string): string => [NAMESPACE, id, ...(slug === undefined ? [] : [slug])].join(":");

/** The ids for the controls of one panel, and for the question which category it is. */
export const panelControlIds = (id: string) => ({ button: (slug?: string) => panelId(id, slug), menu: panelId(id) });

/** Null when it isn't an id of a panel. */
export function parsePanelControlId(customId: string): { panelId: string; slug: string | null } | null {
  const [namespace, id, slug] = customId.split(":");
  if (namespace !== NAMESPACE || !id) return null;
  return { panelId: id, slug: slug || null };
}
