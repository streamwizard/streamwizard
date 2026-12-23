/** What one open tab said last. Every change to it gets a new `presence_ref`. */
type Tab = { presence_ref: string };

/**
 * The tabs on a presence channel, kept up to date from what joins and leaves.
 *
 * Not `channel.presenceState()`: realtime-js 2.105 loses the reference of an
 * entry when something else happens to the same person, and can't take that
 * entry out again. Whoever typed once would be typing forever. The events do
 * have every reference. Later releases don't lose it, and work with this too.
 */
export function openTabs() {
  const tabs = new Map<string, { person: string; tab: Tab }>();

  const add = (person: string, all: Tab[]) => {
    for (const tab of all) if (tab.presence_ref) tabs.set(tab.presence_ref, { person, tab: { ...tab } });
  };

  return {
    /** For a new connection. The server then says again who is there. */
    clear: () => tabs.clear(),
    joined: (event: { key: string; currentPresences: Tab[]; newPresences: Tab[] }) => {
      add(event.key, event.currentPresences);
      add(event.key, event.newPresences);
    },
    left: (event: { key: string; currentPresences: Tab[]; leftPresences: Tab[] }) => {
      add(event.key, event.currentPresences);
      for (const { presence_ref } of event.leftPresences) tabs.delete(presence_ref);
    },
    /** By person. `state` has those who were there before the connection was gone and still are: they don't join again. */
    all: (state: Record<string, Tab[]>) => {
      for (const [person, still] of Object.entries(state)) add(person, still);
      const people: Record<string, Tab[]> = {};
      for (const { person, tab } of tabs.values()) (people[person] ??= []).push(tab);
      return people;
    },
  };
}
