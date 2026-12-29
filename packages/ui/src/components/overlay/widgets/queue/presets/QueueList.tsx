"use client";

import { GroupList, QueueCard, type QueuePresetProps } from "./shared";

/** One card: who plays now, who is next under it. The default look. */
export function QueueList({ view, cfg }: QueuePresetProps) {
  return (
    <QueueCard view={view} cfg={cfg}>
      {view.groups.map((group) => (
        <GroupList key={group.id} group={group} cfg={cfg} />
      ))}
    </QueueCard>
  );
}
